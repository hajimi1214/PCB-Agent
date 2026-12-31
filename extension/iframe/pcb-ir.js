import { canonicalJson, sha256Hex, targetForSnapshot } from './ipc.js';
import { buildStackupLayerCrosswalk } from './stackup-layer-crosswalk.js';

const ADAPTER = 'lceda';
const UNKNOWN_EDITOR_VERSION = 'unknown';
const CANONICAL_DECIMAL = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const LENGTH_UNITS = new Set(['mm', 'mil', 'um', 'inch']);
const MULTI_COPPER_LAYER_ID = 12;
const MAX_EXPLICIT_NET_CLASSES = 256;
const MAX_EXPLICIT_NET_CLASS_MEMBERS = 8192;
const MAX_EXPLICIT_NET_CLASS_NAME_LENGTH = 256;
const NET_RULE_FIELD_SOURCES = Object.freeze({
  safe_spacing: 'Safe Spacing',
  track: 'Track',
  via_size: 'Via Size',
  copper_zone: 'Copper Zone',
  plane_zone: 'Plane Zone',
  blind_buried_via: 'Blind/Buried Via',
  net_length_range: 'Net Length Range',
  solder_mask_expansion: 'Solder Mask Expansion',
  paste_mask_expansion: 'Paste Mask Expansion',
});

function factUnknown(reason, evidence = null) {
  const evidenceRefs = Array.isArray(evidence) ? evidence : evidence ? [evidence] : [];
  return { status: 'unknown', evidence_refs: evidenceRefs, limitation_codes: [reason] };
}

function factObserved(value, evidence) {
  return { status: 'observed', value, evidence_refs: [evidence], limitation_codes: [] };
}

function factUnsupported(reason, evidence = null) {
  const evidenceRefs = Array.isArray(evidence) ? evidence : evidence ? [evidence] : [];
  return { status: 'unsupported', evidence_refs: evidenceRefs, limitation_codes: [reason] };
}

function factDerived(value, evidenceRefs, limitationCodes) {
  return { status: 'derived', value, evidence_refs: evidenceRefs, limitation_codes: limitationCodes };
}

function factCandidate(value, evidenceRefs) {
  return {
    status: 'candidate', value, evidence_refs: evidenceRefs,
    limitation_codes: ['layer_id_namespace_unconfirmed', 'exact_raw_id_equality_only'],
  };
}

function collectionCoverage(status, expected, observed, omittedReason = null) {
  return { status, expected, observed, omitted_reason: omittedReason };
}

function unknownCoverage(reason) {
  return collectionCoverage('unknown', null, null, reason);
}

function partialCoverage(expected, observed, reason) {
  return collectionCoverage('partial', expected, observed, reason);
}

function exactCoverage(count) {
  return collectionCoverage('complete', count, count);
}

function nativeIdentity(documentType, nativeId) {
  return { adapter_id: ADAPTER, document_type: documentType, native_id: nativeId };
}

function capturedLibraryIdentity(row, componentIndex, prefix, objectType, documentType, documentInfo, evidence) {
  const libraryUuid = row?.[`${prefix}LibraryUuid`];
  const uuid = row?.[`${prefix}Uuid`];
  const evidenceRefs = [
    evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, `${prefix}LibraryUuid`)),
    evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, `${prefix}Uuid`)),
  ];
  const libraryValue = usableNativeId(libraryUuid);
  const uuidValue = usableNativeId(uuid);
  if (!libraryValue || !uuidValue) {
    return {
      identity: null,
      evidenceRefs,
      reason: libraryUuid?.status !== 'observed' ? libraryUuid?.reason || 'library_uuid_not_observed'
        : uuid?.status !== 'observed' ? uuid?.reason || 'library_object_uuid_not_observed'
          : 'library_identity_field_empty_or_invalid',
    };
  }
  // Preserve both library namespace and object UUID; a bare object UUID may collide across libraries.
  return {
    identity: nativeIdentity(objectType, JSON.stringify([libraryValue, uuidValue])),
    evidenceRefs,
    reason: null,
  };
}

function observedString(fact, evidence) {
  return fact?.status === 'observed' && typeof fact.value === 'string'
    ? factObserved(fact.value, evidence)
    : factUnknown(fact?.reason || 'native_string_not_observed');
}

function observedBoolean(fact, evidence) {
  return fact?.status === 'observed' && typeof fact.value === 'boolean'
    ? factObserved(fact.value, evidence)
    : factUnknown(fact?.reason || 'native_boolean_not_observed');
}

function usableNativeId(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.length > 0
    ? fact.value
    : null;
}

function apiFieldPath(kind, index, field) {
  return `/details/${kind}/${index}/${field}`;
}

function componentRows(snapshot) {
  return Array.isArray(snapshot.details?.components) ? snapshot.details.components : [];
}

function pinRows(snapshot) {
  return Array.isArray(snapshot.details?.pins) ? snapshot.details.pins : [];
}

function padRows(snapshot) {
  return Array.isArray(snapshot.details?.pads) ? snapshot.details.pads : [];
}

function footprintRows(snapshot) {
  return Array.isArray(snapshot.details?.footprints) ? snapshot.details.footprints : [];
}

function netRows(snapshot) {
  return Array.isArray(snapshot.details?.nets) ? snapshot.details.nets : [];
}

function isDenseArray(values) {
  if (!Array.isArray(values)) return false;
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
  }
  return true;
}

function isBoundedNonEmptyStringArray(values, maximumLength) {
  return isDenseArray(values) && values.every(value =>
    typeof value === 'string' && value.length > 0 && value.length <= maximumLength);
}

function copperPrimitiveRows(snapshot) {
  return Array.isArray(snapshot.details?.copperPrimitives) ? snapshot.details.copperPrimitives : [];
}

function primitiveInventoryRows(snapshot) {
  return Array.isArray(snapshot.details?.primitiveInventory) ? snapshot.details.primitiveInventory : [];
}

function layerRows(snapshot) {
  return Array.isArray(snapshot.details?.layers) ? snapshot.details.layers : [];
}

function stackupRows(snapshot) {
  const rows = snapshot.details?.stackup?.status === 'observed'
    ? snapshot.details.stackup.value?.layers : null;
  return rows?.status === 'observed' && Array.isArray(rows.value) ? rows.value : null;
}

function decimalIsPositive(value) {
  if (value.startsWith('-')) return false;
  return /[1-9]/.test(value);
}

function sourceType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function rawDecimalFact(fact, evidence, { positive = false } = {}) {
  if (fact?.status !== 'observed' || !['number', 'string'].includes(sourceType(fact.value))) {
    return factUnknown(fact?.reason || 'native_decimal_not_observed', evidence);
  }
  const value = String(fact.value);
  if (!CANONICAL_DECIMAL.test(value) || (positive && !decimalIsPositive(value))) {
    return factUnknown('native_decimal_format_or_range_unsupported', evidence);
  }
  return factObserved(value, evidence);
}

const NATIVE_GEOMETRY_LIMITATIONS = [
  'pcb_native_unit_from_installed_api_docs',
  'native_board_origin_not_documented',
  'host_runtime_geometry_unverified',
];

function nativeCoordinatePoint(row, xName, yName, frameId, fieldEvidence) {
  const xEvidence = fieldEvidence(xName);
  const yEvidence = fieldEvidence(yName);
  const x = rawDecimalFact(row[xName], xEvidence);
  const y = rawDecimalFact(row[yName], yEvidence);
  if (x.status !== 'observed' || y.status !== 'observed') return null;
  return {
    x: { value: x.value, unit: 'mil' },
    y: { value: y.value, unit: 'mil' },
    frame_id: frameId,
  };
}

function nativeLengthFact(row, fieldName, fieldEvidence, reason) {
  const source = fieldEvidence(fieldName);
  const value = rawDecimalFact(row[fieldName], source, { positive: true });
  return value.status === 'observed'
    ? factDerived({ value: value.value, unit: 'mil' }, [source], [
      'pcb_native_unit_from_installed_api_docs', 'host_runtime_geometry_unverified',
    ])
    : factUnknown(value.limitation_codes?.[0] || reason, source);
}

function halfPositiveDecimal(value) {
  const [whole, fraction = ''] = value.split('.');
  let numerator = BigInt(`${whole}${fraction}` || '0');
  let scale = fraction.length;
  if (numerator % 2n) {
    numerator *= 5n;
    scale += 1;
  } else {
    numerator /= 2n;
  }
  const digits = numerator.toString().padStart(scale + 1, '0');
  if (!scale) return digits;
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '');
}

function nativePrimitiveGeometry(row, source, index, documentType, documentInfo, frameId, evidence) {
  const fieldEvidence = field => evidence(documentType, documentInfo.uuid, apiFieldPath(source, index, field));
  const geometryFields = nativeGeometryFieldsByKind[row.kind] || [];
  const evidenceRefs = geometryFields.map(fieldEvidence);
  const unknown = reason => factUnknown(reason, evidenceRefs);
  const point = (xName, yName) => nativeCoordinatePoint(row, xName, yName, frameId, fieldEvidence);
  const typedPoint = (value, refs, reason) => value
    ? factDerived(value, refs, NATIVE_GEOMETRY_LIMITATIONS)
    : factUnknown(reason, evidenceRefs);

  if (row.kind === 'line' || row.kind === 'arc') {
    const start = point('startX', 'startY');
    const end = point('endX', 'endY');
    if (!start || !end) return unknown('native_track_endpoints_not_observed_or_invalid');
    const width = nativeLengthFact(row, 'lineWidth', fieldEvidence, 'native_track_width_not_observed_or_invalid');
    const geometry = {
      kind: row.kind === 'line' ? 'segment' : 'arc',
      frame_id: frameId,
      points: [start, end],
      center: null,
      width,
      height: null,
      radius: null,
      opaque_payload: null,
    };
    if (row.kind === 'arc') {
      geometry.center = factUnknown('native_arc_center_not_mapped', evidenceRefs);
      geometry.radius = factUnknown('native_arc_radius_not_mapped', evidenceRefs);
    }
    return factDerived(geometry, evidenceRefs, [
      ...NATIVE_GEOMETRY_LIMITATIONS,
      ...(row.kind === 'arc' ? ['arc_angle_and_direction_remain_in_raw_payload'] : []),
    ]);
  }

  if (row.kind === 'via') {
    const center = point('x', 'y');
    if (!center) return unknown('native_via_center_not_observed_or_invalid');
    const diameterEvidence = fieldEvidence('diameter');
    const diameter = rawDecimalFact(row.diameter, diameterEvidence, { positive: true });
    const radius = diameter.status === 'observed'
      ? factDerived({ value: halfPositiveDecimal(diameter.value), unit: 'mil' }, [diameterEvidence], [
        'via_radius_derived_from_documented_outer_diameter', 'host_runtime_geometry_unverified',
      ])
      : factUnknown(diameter.limitation_codes?.[0] || 'native_via_outer_diameter_not_observed_or_invalid', diameterEvidence);
    return factDerived({
      kind: 'via', frame_id: frameId, points: [],
      center: typedPoint(center, [fieldEvidence('x'), fieldEvidence('y')], 'native_via_center_not_observed_or_invalid'),
      width: null,
      height: null,
      radius,
      opaque_payload: null,
    }, evidenceRefs, [
      ...NATIVE_GEOMETRY_LIMITATIONS,
      'via_drill_and_layer_span_remain_raw_only',
    ]);
  }

  return unknown('native_geometry_frame_and_unit_unverified_payload_preserved');
}

function rawStringFact(fact, evidence, missingReason) {
  return fact?.status === 'observed' && typeof fact.value === 'string'
    ? factObserved(fact.value, evidence)
    : factUnknown(fact?.reason || missingReason, evidence);
}

function rawBooleanFact(fact, evidence, missingReason) {
  return fact?.status === 'observed' && typeof fact.value === 'boolean'
    ? factObserved(fact.value, evidence)
    : factUnknown(fact?.reason || missingReason, evidence);
}

function rawNativeIdFact(fact, evidence) {
  return fact?.status === 'observed' && ['string', 'number'].includes(sourceType(fact.value))
    ? factObserved(String(fact.value), evidence)
    : factUnknown(fact?.reason || 'stackup_native_layer_id_not_observed', evidence);
}

function rawIntegerFact(fact, evidence, missingReason) {
  return fact?.status === 'observed' && Number.isSafeInteger(fact.value)
    ? factObserved(fact.value, evidence)
    : factUnknown(fact?.reason || missingReason, evidence);
}

function rawPadShapePayload(fact, evidence, holeFact = null, holeEvidence = null) {
  const seen = new Set();
  let items = 0;
  const isJsonValue = (value, depth = 0) => {
    if (++items > 8192 || depth > 8) return false;
    if (value === null || ['string', 'boolean'].includes(typeof value)) return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (Array.isArray(value)) return value.every(item => isJsonValue(item, depth + 1));
    if (typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || seen.has(value)) return false;
    seen.add(value);
    const valid = Object.entries(value).every(([key, item]) => typeof key === 'string' && isJsonValue(item, depth + 1));
    seen.delete(value);
    return valid;
  };
  try {
    const payload = {};
    const evidenceRefs = [];
    if (fact?.status === 'observed') {
      if (!isJsonValue(fact.value)) return factUnknown('native_pad_shape_not_bounded_plain_json', evidence);
      const nativeJson = JSON.stringify(fact.value);
      if (typeof nativeJson !== 'string' || new TextEncoder().encode(nativeJson).byteLength > 8192) {
        return factUnknown('native_pad_shape_not_bounded_plain_json', evidence);
      }
      payload.native_json = nativeJson;
      evidenceRefs.push(evidence);
    }
    if (holeFact?.status === 'observed') {
      if (!isJsonValue(holeFact.value)) return factUnknown('native_pad_hole_not_bounded_plain_json', holeEvidence);
      const nativeHoleJson = JSON.stringify(holeFact.value);
      if (typeof nativeHoleJson !== 'string' || new TextEncoder().encode(nativeHoleJson).byteLength > 8192) {
        return factUnknown('native_pad_hole_not_bounded_plain_json', holeEvidence);
      }
      payload.native_hole_json = nativeHoleJson;
      evidenceRefs.push(holeEvidence);
    }
    if (evidenceRefs.length === 0) {
      return factUnknown(fact?.reason || holeFact?.reason || 'native_pad_shape_not_observed', evidence);
    }
    return { status: 'observed', value: payload, evidence_refs: evidenceRefs, limitation_codes: [] };
  } catch {
    return factUnknown('native_pad_shape_not_bounded_plain_json', evidence);
  }
}

function decimalParts(value) {
  if (typeof value !== 'string' || value.length > 128 || !CANONICAL_DECIMAL.test(value)) return null;
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [integer, fraction = ''] = unsigned.split('.');
  const coefficient = BigInt(`${integer}${fraction}`) * (negative ? -1n : 1n);
  return { coefficient, scale: fraction.length };
}

function compareDecimalParts(left, right) {
  const scale = Math.max(left.scale, right.scale);
  const leftValue = left.coefficient * 10n ** BigInt(scale - left.scale);
  const rightValue = right.coefficient * 10n ** BigInt(scale - right.scale);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function decimalText(coefficient, scale) {
  const negative = coefficient < 0n;
  let digits = (negative ? -coefficient : coefficient).toString();
  if (scale > 0) {
    digits = digits.padStart(scale + 1, '0');
    const point = digits.length - scale;
    digits = `${digits.slice(0, point)}.${digits.slice(point)}`.replace(/\.?0+$/, '');
    if (!digits || digits === '.') digits = '0';
  }
  return `${negative ? '-' : ''}${digits}`;
}

function roundedRectangleRadius(width, height, roundRatio) {
  const widthParts = decimalParts(width);
  const heightParts = decimalParts(height);
  const ratioParts = decimalParts(roundRatio);
  if (!widthParts || !heightParts || !ratioParts || ratioParts.coefficient < 0n ||
    compareDecimalParts(ratioParts, { coefficient: 100n, scale: 0 }) > 0) return null;
  const minimum = compareDecimalParts(widthParts, heightParts) <= 0 ? widthParts : heightParts;
  // The documented round value is measured in 1/200 of the shorter side.
  return decimalText(ratioParts.coefficient * minimum.coefficient * 5n,
    ratioParts.scale + minimum.scale + 3);
}

function padDimension(value, fieldEvidence) {
  const raw = rawDecimalFact({ status: 'observed', value }, fieldEvidence, { positive: true });
  return raw.status === 'observed'
    ? factObserved({ value: raw.value, unit: 'mil' }, fieldEvidence)
    : factUnknown(raw.limitation_codes[0] || 'native_pad_dimension_invalid', fieldEvidence);
}

function nativePadShapeFacts(shapeFact, holeFact, shapeEvidence, holeEvidence) {
  const unknown = (reason, evidence = shapeEvidence) => factUnknown(reason, evidence);
  const holeDiameter = () => {
    if (holeFact?.status !== 'observed') {
      return unknown(holeFact?.reason || 'native_pad_hole_not_observed', holeEvidence);
    }
    if (holeFact.value === null) return unknown('native_pad_hole_not_applicable', holeEvidence);
    if (Array.isArray(holeFact.value) && holeFact.value[0] === 'ROUND' && holeFact.value.length === 2) {
      return padDimension(holeFact.value[1], holeEvidence);
    }
    return unknown('native_pad_hole_is_not_a_round_drill', holeEvidence);
  };
  const unknownShape = reason => ({
    kind: unknown(reason),
    width: unknown('native_pad_shape_dimensions_not_mapped'),
    height: unknown('native_pad_shape_dimensions_not_mapped'),
    corner_radius: unknown('native_pad_corner_radius_not_mapped'),
    hole_diameter: holeDiameter(),
  });
  const malformedShape = reason => unknownShape(reason);
  if (shapeFact?.status !== 'observed') return unknownShape(shapeFact?.reason || 'native_pad_shape_not_observed');
  const shape = shapeFact.value;
  if (!Array.isArray(shape) || typeof shape[0] !== 'string') return unknownShape('native_pad_shape_tuple_invalid');

  let kind;
  let width = unknown('native_pad_shape_dimensions_not_mapped');
  let height = unknown('native_pad_shape_dimensions_not_mapped');
  let cornerRadius = unknown('native_pad_corner_radius_not_mapped');
  const observedKind = value => factObserved(value, shapeEvidence);
  const dimensions = (rawWidth, rawHeight) => ({
    width: padDimension(rawWidth, shapeEvidence),
    height: padDimension(rawHeight, shapeEvidence),
  });

  if ((shape[0] === 'ELLIPSE' || shape[0] === 'OVAL') && shape.length === 3) {
    const mapped = dimensions(shape[1], shape[2]);
    width = mapped.width;
    height = mapped.height;
    if (width.status !== 'observed' || height.status !== 'observed') {
      return malformedShape('native_pad_shape_dimensions_invalid');
    }
    const parsedWidth = width.status === 'observed' ? decimalParts(width.value?.value) : null;
    const parsedHeight = height.status === 'observed' ? decimalParts(height.value?.value) : null;
    if (!parsedWidth || !parsedHeight) return malformedShape('native_pad_shape_dimensions_invalid');
    kind = observedKind(shape[0] === 'OVAL' ? 'oval'
      : compareDecimalParts(parsedWidth, parsedHeight) === 0 ? 'circle' : 'ellipse');
  } else if (shape[0] === 'RECT' && shape.length === 4) {
    const mapped = dimensions(shape[1], shape[2]);
    width = mapped.width;
    height = mapped.height;
    if (width.status !== 'observed' || height.status !== 'observed') {
      return malformedShape('native_pad_shape_dimensions_invalid');
    }
    kind = observedKind('rectangle');
    const widthValue = width.status === 'observed' ? width.value.value : null;
    const heightValue = height.status === 'observed' ? height.value.value : null;
    const ratio = rawDecimalFact({ status: 'observed', value: shape[3] }, shapeEvidence);
    const radius = ratio.status === 'observed'
      ? roundedRectangleRadius(widthValue, heightValue, ratio.value) : null;
    if (radius === null) {
      return malformedShape('native_pad_corner_radius_invalid_or_unsupported');
    }
    cornerRadius = factObserved({ value: radius, unit: 'mil' }, shapeEvidence);
  } else if (shape[0] === 'NGON' && shape.length === 3) {
    const diameter = rawDecimalFact({ status: 'observed', value: shape[1] }, shapeEvidence, { positive: true });
    if (diameter.status !== 'observed' || !Number.isSafeInteger(shape[2]) || shape[2] <= 2) {
      return malformedShape('native_pad_polygon_parameters_invalid');
    }
    kind = observedKind('polygon');
  } else if (shape[0] === 'POLYGON' && shape.length === 2) {
    const commands = new Set(['L', 'ARC', 'CARC', 'C', 'R', 'CIRCLE']);
    const isPolygonSource = source => Array.isArray(source) && source.length > 0 && source.every(value =>
      (typeof value === 'number' && Number.isFinite(value)) || commands.has(value));
    const source = shape[1];
    if (!isPolygonSource(source) && !(Array.isArray(source) && source.length > 0 && source.every(isPolygonSource))) {
      return malformedShape('native_pad_polygon_source_invalid');
    }
    kind = observedKind('polygon');
  } else {
    return unknownShape('native_pad_shape_format_not_mapped');
  }

  return { kind, width, height, corner_radius: cornerRadius, hole_diameter: holeDiameter() };
}

function rawValueFact(fact, evidence, missingReason) {
  if (fact?.status !== 'observed' || !['number', 'string'].includes(sourceType(fact.value))) {
    return factUnknown(fact?.reason || missingReason, evidence);
  }
  return factObserved(String(fact.value), evidence);
}

function rawTypeFact(fact, evidence, missingReason) {
  return fact?.status === 'observed'
    ? factObserved(sourceType(fact.value), evidence)
    : factUnknown(fact?.reason || missingReason, evidence);
}

function nativePoseJson(nativeObject, fieldNames, schemaId, evidenceForField, mirrorConvention = false) {
  const fields = {};
  const evidenceRefs = fieldNames.map(evidenceForField);
  for (const field of fieldNames) {
    const fact = nativeObject[field];
    if (fact?.status !== 'observed') {
      fields[field] = { status: 'unknown', reason: fact?.reason || 'native_pose_field_not_observed' };
    } else if (fact.value === null || typeof fact.value === 'string' || typeof fact.value === 'boolean' ||
      typeof fact.value === 'number' && Number.isFinite(fact.value)) {
      fields[field] = {
        status: 'observed',
        valueType: fact.value === null ? 'null' : typeof fact.value,
        value: fact.value,
      };
    } else {
      fields[field] = { status: 'unknown', reason: 'native_pose_value_not_a_finite_json_scalar' };
    }
  }
  const payload = {
    schema_id: schemaId,
    coordinate_frame: 'unknown',
    coordinate_unit: 'unknown',
    rotation_convention: 'unknown',
    fields,
  };
  if (mirrorConvention) payload.mirror_convention = 'unknown';
  const serialized = JSON.stringify(payload);
  if (new TextEncoder().encode(serialized).byteLength > 65_536) {
    const poseKind = schemaId.split('/')[0].replaceAll('-', '_');
    return { status: 'unknown', evidence_refs: evidenceRefs,
      limitation_codes: [`${poseKind}_payload_exceeds_65536_bytes`] };
  }
  return { status: 'observed', value: serialized, evidence_refs: evidenceRefs, limitation_codes: [] };
}

function nativePadPoseJson(pad, evidenceForField) {
  return nativePoseJson(pad, ['x', 'y', 'rotation'], 'pcb-agent-native-pad-pose/1', evidenceForField);
}

function nativeComponentPoseJson(component, evidenceForField) {
  return nativePoseJson(component, ['x', 'y', 'rotation', 'mirror'],
    'pcb-agent-native-component-pose/1', evidenceForField, true);
}

function nativeComponentAttributes(component, evidenceForField) {
  const rawProperties = component?.otherProperty;
  const rawEvidence = evidenceForField('otherProperty');
  let otherPropertiesJson = factUnknown(rawProperties?.reason || 'native_other_properties_not_observed', rawEvidence);
  if (rawProperties?.status === 'observed' && rawProperties.value && typeof rawProperties.value === 'object' &&
    !Array.isArray(rawProperties.value)) {
    try {
      const seen = new Set();
      let entries = 0;
      const copyJson = (value, depth = 0) => {
        if (++entries > 8192 || depth > 16) throw new Error('native_component_attributes_too_large');
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number') {
          if (!Number.isFinite(value)) throw new Error('native_component_attribute_nonfinite');
          return value;
        }
        if (Array.isArray(value)) return value.map(item => copyJson(item, depth + 1));
        if (typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || seen.has(value)) {
          throw new Error('native_component_attribute_not_plain_json');
        }
        seen.add(value);
        const copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJson(item, depth + 1)]));
        seen.delete(value);
        return copy;
      };
      const serialized = JSON.stringify(copyJson(rawProperties.value));
      if (new TextEncoder().encode(serialized).byteLength > 65_536) throw new Error('native_component_attributes_too_large');
      otherPropertiesJson = factObserved(serialized, rawEvidence);
    } catch {
      otherPropertiesJson = factUnknown('native_other_properties_not_safe_json_or_too_large', rawEvidence);
    }
  }
  return {
    name: rawStringFact(component?.name, evidenceForField('name'), 'native_name_not_observed'),
    component_type: rawStringFact(component?.componentType, evidenceForField('componentType'),
      'native_component_type_not_observed'),
    add_into_bom: rawBooleanFact(component?.addIntoBom, evidenceForField('addIntoBom'),
      'native_component_add_into_bom_not_observed'),
    manufacturer: rawStringFact(component?.manufacturer, evidenceForField('manufacturer'), 'native_manufacturer_not_observed'),
    manufacturer_id: rawStringFact(component?.manufacturerId, evidenceForField('manufacturerId'), 'native_manufacturer_id_not_observed'),
    model: factUnknown('native_model_field_not_exposed'),
    supplier: rawStringFact(component?.supplier, evidenceForField('supplier'), 'native_supplier_not_observed'),
    supplier_id: rawStringFact(component?.supplierId, evidenceForField('supplierId'), 'native_supplier_id_not_observed'),
    other_properties_json: otherPropertiesJson,
  };
}

function physicalLengthFact(rawValue, unit, evidence) {
  if (unit?.status !== 'observed' || !LENGTH_UNITS.has(unit.value)) {
    return factUnknown('stackup_length_unit_unknown_or_unsupported', evidence);
  }
  const decimal = rawDecimalFact(rawValue, evidence, { positive: true });
  if (decimal.status !== 'observed') return decimal;
  return factObserved({ value: decimal.value, unit: unit.value }, evidence);
}

function constraintRegionRows(snapshot) {
  return Array.isArray(snapshot.details?.constraintRegions) ? snapshot.details.constraintRegions : [];
}

const nativeGeometryFieldsByKind = {
  line: ['startX', 'startY', 'endX', 'endY', 'lineWidth', 'primitiveLock'],
  arc: ['startX', 'startY', 'endX', 'endY', 'lineWidth', 'arcAngle', 'primitiveLock'],
  via: ['x', 'y', 'holeDiameter', 'diameter', 'viaType', 'blindViaRule', 'primitiveLock'],
  board_outline: ['lineWidth', 'polygonSource', 'primitiveLock'],
  copper_pour: ['lineWidth', 'pourFillMethod', 'pourName', 'complexPolygonSource', 'primitiveLock'],
  poured_copper: ['primitiveId', 'pourPrimitiveId', 'layer', 'fills'],
};

function nativeGeometryJson(row) {
  const fields = {};
  const seen = new Set();
  let itemCount = 0;
  const copyJsonValue = (value, depth = 0) => {
    if (++itemCount > 8192 || depth > 8) throw new Error('native_geometry_payload_too_large');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('native_geometry_value_not_finite');
      return value;
    }
    if (Array.isArray(value)) return value.map(item => copyJsonValue(item, depth + 1));
    if (typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || seen.has(value)) {
      throw new Error('native_geometry_value_not_plain_json');
    }
    seen.add(value);
    try {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJsonValue(item, depth + 1)]));
    } finally {
      seen.delete(value);
    }
  };

  for (const field of nativeGeometryFieldsByKind[row.kind] || []) {
    const fact = row[field];
    if (fact?.status !== 'observed') {
      fields[field] = { status: 'unknown', reason: fact?.reason || 'native_geometry_field_not_observed' };
      continue;
    }
    try {
      fields[field] = { status: 'observed', valueType: fact.value === null ? 'null' : Array.isArray(fact.value) ? 'array' : typeof fact.value,
        value: copyJsonValue(fact.value) };
    } catch (error) {
      fields[field] = { status: 'unknown', reason: error instanceof Error ? error.message : 'native_geometry_value_invalid' };
    }
  }

  const serialized = JSON.stringify({
    schema_id: 'pcb-agent-native-geometry/1',
    source_kind: row.kind,
    coordinate_unit: 'unknown',
    coordinate_frame: 'unknown',
    fields,
  });
  return new TextEncoder().encode(serialized).byteLength <= 65_536 ? serialized : null;
}

function capturedFact(fact, evidence) {
  return fact?.status === 'observed'
    ? factObserved(fact.value, evidence)
    : factUnknown(fact?.reason || 'native_value_not_observed');
}

function capturedNetReference(fact, evidence) {
  if (fact?.status !== 'observed') return factUnknown(fact?.reason || 'native_net_not_observed');
  if (fact.value === null) return factObserved({ net_id: null }, evidence);
  if (typeof fact.value === 'string' && fact.value.length > 0) {
    return factObserved({ net_id: `net:${fact.value}` }, evidence);
  }
  return factUnknown('native_net_value_invalid');
}

function buildPhysicalPad(pad, padIndex, documentType, documentInfo, evidence, knownNetGroups, duplicateNetNames,
  nativeLayerRows, layerInventoryComplete, activeCopperLayers) {
  const fieldEvidence = field => evidence(documentType, documentInfo.uuid, apiFieldPath('pads', padIndex, field));
  const padEvidence = fieldEvidence('primitiveId');
  const shapeEvidence = fieldEvidence('shape');
  const holeEvidence = fieldEvidence('hole');
  const nativePadType = rawIntegerFact(pad.padType, fieldEvidence('padType'), 'native_pad_type_not_observed');
  const holeOffsetX = rawDecimalFact(pad.holeOffsetX, fieldEvidence('holeOffsetX'));
  const holeOffsetY = rawDecimalFact(pad.holeOffsetY, fieldEvidence('holeOffsetY'));
  const holeRotation = rawDecimalFact(pad.holeRotation, fieldEvidence('holeRotation'));
  const locked = observedBoolean(pad.primitiveLock, fieldEvidence('primitiveLock'));
  const isMultiLayerPad = pad.layer?.status === 'observed' && pad.layer.value === MULTI_COPPER_LAYER_ID;
  const nativeLayerId = pad.layer?.status === 'observed' && Number.isSafeInteger(pad.layer.value)
    ? String(pad.layer.value) : null;
  const matchingLayerIndices = nativeLayerId === null ? [] : nativeLayerRows.flatMap((row, index) =>
    row?.id?.status === 'observed' && Number.isSafeInteger(row.id.value) && String(row.id.value) === nativeLayerId
      ? [index] : []);
  const layerIds = isMultiLayerPad && layerInventoryComplete && activeCopperLayers.length > 0
    ? { status: 'observed', value: activeCopperLayers.map(layer => layer.id), evidence_refs: [
      fieldEvidence('layer'),
      evidence(documentType, documentInfo.uuid, '/statistics/copperLayers'),
      ...nativeLayerRows.flatMap((_layer, index) => [
        evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'id')),
        evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'type')),
        evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'layerStatus')),
      ]),
    ], limitation_codes: [] }
    : isMultiLayerPad
      ? factUnknown(layerInventoryComplete
        ? 'native_pad_multi_layer_inventory_empty'
        : 'native_pad_multi_layer_inventory_incomplete', fieldEvidence('layer'))
      : matchingLayerIndices.length === 1
    ? { status: 'observed', value: [nativeLayerId], evidence_refs: [
      fieldEvidence('layer'), evidence(documentType, documentInfo.uuid,
        apiFieldPath('layers', matchingLayerIndices[0], 'id')),
    ], limitation_codes: [] }
    : factUnknown(pad.layer?.status === 'observed'
      ? nativeLayerId === null ? 'native_pad_layer_id_invalid'
        : matchingLayerIndices.length ? 'native_pad_layer_id_ambiguous_in_layer_inventory'
          : 'native_pad_layer_id_not_found_in_layer_inventory'
      : pad.layer?.reason || 'native_pad_layer_not_observed', fieldEvidence('layer'));
  const shapeFacts = nativePadShapeFacts(pad.shape, pad.hole, shapeEvidence, holeEvidence);
  const nativePose = nativePadPoseJson(pad, fieldEvidence);
  const netName = pad.net?.status === 'observed' && typeof pad.net.value === 'string' ? pad.net.value : null;
  const noNetDeclared = pad.net?.status === 'observed' && pad.net.value === '';
  const resolvedNet = netName && knownNetGroups.has(netName) && !duplicateNetNames.has(netName)
    ? `net:${netName}` : null;
  return {
    pad_id: usableNativeId(pad.primitiveId),
    pad_number: pad.number?.status === 'observed' && typeof pad.number.value === 'string'
      ? factObserved(pad.number.value, fieldEvidence('number'))
      : factUnknown(pad.number?.reason || 'pad_number_type_or_value_unavailable'),
    local_position: factUnknown('pad_coordinates_not_mapped_to_verified_footprint_frame'),
    local_angle_degrees: factUnknown('pad_rotation_convention_not_verified'),
    mirrored_x: factUnknown('pad_mirror_state_not_read'),
    shape: {
      ...shapeFacts,
      opaque_payload: rawPadShapePayload(pad.shape, shapeEvidence, pad.hole, holeEvidence),
    },
    net_id: noNetDeclared
      ? factObserved({ net_id: null }, fieldEvidence('net'))
      : resolvedNet
      ? factObserved({ net_id: resolvedNet }, fieldEvidence('net'))
      : factUnknown('pad_net_not_resolved_to_one_unique_observed_net_name', fieldEvidence('net')),
    layer_ids: layerIds,
    plated: observedBoolean(pad.metallization, fieldEvidence('metallization')),
    native_pad_type: nativePadType,
    raw_hole_offset_x: holeOffsetX,
    raw_hole_offset_y: holeOffsetY,
    raw_hole_rotation: holeRotation,
    native_pose_json: nativePose,
    locked,
    evidence_refs: [padEvidence],
  };
}

function rawNativeGeometryFact(fact, limitationCodes = []) {
  if (fact?.status !== 'observed') {
    return { status: 'unknown', reason: fact?.reason || 'native_geometry_field_not_observed' };
  }
  const convert = value => {
    if (typeof value === 'number') return Number.isSafeInteger(value) ? value : String(value);
    if (Array.isArray(value)) return value.map(convert);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(item)]));
    return value;
  };
  return { status: 'observed', value: convert(fact.value), ...(limitationCodes.length ? { limitation_codes: limitationCodes } : {}) };
}

function footprintPadDefinition(pad, padIndex, footprintIndex, documentType, documentInfo, frameId, evidence) {
  const fieldEvidence = field => evidence(documentType, documentInfo.uuid,
    apiFieldPath(`footprints/${footprintIndex}/geometry/value/pads`, padIndex, field));
  const padId = usableNativeId(pad?.padId);
  if (!padId) return null;
  const xEvidence = fieldEvidence('x');
  const yEvidence = fieldEvidence('y');
  const x = rawDecimalFact(pad.x, xEvidence);
  const y = rawDecimalFact(pad.y, yEvidence);
  const localPosition = x.status === 'observed' && y.status === 'observed'
    ? { status: 'observed', value: {
      x: { value: x.value, unit: 'mil' }, y: { value: y.value, unit: 'mil' }, frame_id: frameId,
    }, evidence_refs: [xEvidence, yEvidence], limitation_codes: [] }
    : { status: 'unknown', evidence_refs: [xEvidence, yEvidence],
      limitation_codes: [x.status === 'observed' ? y.limitation_codes[0] : x.limitation_codes[0]] };
  const nativeShape = rawStringFact(pad.shape, fieldEvidence('shape'), 'footprint_pad_shape_not_observed');
  const shapeKinds = { RECT: 'rectangle', OVAL: 'oval', ELLIPSE: 'ellipse', POLYGON: 'polygon' };
  const shapeKind = nativeShape.status === 'observed' ? shapeKinds[nativeShape.value] || 'unknown' : 'unknown';
  const dimension = (field, reason) => {
    const raw = rawDecimalFact(pad[field], fieldEvidence(field), { positive: true });
    return raw.status === 'observed'
      ? factObserved({ value: raw.value, unit: 'mil' }, fieldEvidence(field))
      : factUnknown(raw.limitation_codes[0] || reason, fieldEvidence(field));
  };
  const rotation = rawDecimalFact(pad.rotation, fieldEvidence('rotation'));
  const nativePose = nativePoseJson({ rotation: pad.rotation, type: pad.type }, ['rotation', 'type'],
    'pcb-agent-native-footprint-pad/1', fieldEvidence);
  const nativeGeometryFields = {
    shape: rawNativeGeometryFact(pad.shape),
    holeType: rawNativeGeometryFact(pad.holeType),
    slotSize: rawNativeGeometryFact(pad.slotSize),
    layerIds: rawNativeGeometryFact(pad.layerIds),
    bbox: rawNativeGeometryFact(pad.bbox, ['native_bbox_frame_not_projected']),
  };
  const nativeGeometryEvidence = Object.keys(nativeGeometryFields).map(fieldEvidence);
  const nativeGeometryObserved = Object.values(nativeGeometryFields).some(field => field.status === 'observed');
  const opaquePayload = nativeGeometryObserved
    ? { status: 'observed', value: { native_geometry_fields: nativeGeometryFields },
      evidence_refs: nativeGeometryEvidence, limitation_codes: [] }
    : factUnknown('footprint_pad_native_geometry_not_observed', nativeGeometryEvidence[0]);
  return {
    pad_id: padId,
    pad_number: observedString(pad.padNumber, fieldEvidence('padNumber')),
    local_position: localPosition,
    local_angle_degrees: factUnknown(rotation.status === 'observed'
      ? 'footprint_pad_rotation_convention_not_verified' : rotation.limitation_codes[0]),
    mirrored_x: factUnknown('footprint_pad_mirror_state_not_read'),
    shape: {
      kind: shapeKind === 'unknown'
        ? factUnknown(nativeShape.status === 'observed' ? 'footprint_pad_shape_not_mapped' : nativeShape.reason,
          fieldEvidence('shape'))
        : factObserved(shapeKind, fieldEvidence('shape')),
      width: ['rectangle', 'oval', 'ellipse', 'polygon'].includes(shapeKind) ? dimension('width', 'footprint_pad_width_not_observed')
        : factUnknown('footprint_pad_width_not_mapped_for_native_shape', fieldEvidence('width')),
      height: ['rectangle', 'oval', 'ellipse', 'polygon'].includes(shapeKind) ? dimension('height', 'footprint_pad_height_not_observed')
        : factUnknown('footprint_pad_height_not_mapped_for_native_shape', fieldEvidence('height')),
      corner_radius: factUnknown('footprint_pad_corner_radius_not_provided_by_geometry_api'),
      hole_diameter: dimension('holeDiameter', 'footprint_pad_hole_diameter_not_observed'),
      opaque_payload: opaquePayload,
    },
    net_id: factUnknown('library_footprint_pad_has_no_board_net'),
    layer_ids: factUnknown('footprint_library_layer_ids_not_mapped_to_board_layers', fieldEvidence('layerIds')),
    plated: observedBoolean(pad.plated, fieldEvidence('plated')),
    native_pose_json: nativePose.status === 'observed'
      ? { status: 'observed', value: nativePose.value, evidence_refs: nativePose.evidence_refs, limitation_codes: [] }
      : nativePose,
    evidence_refs: [fieldEvidence('padId')],
  };
}

function footprintDefinition(captured, footprintIndex, documentType, documentInfo, evidence) {
  const row = captured.geometryRow;
  const geometry = row?.geometry;
  const identityEvidence = captured.evidenceRefs;
  if (geometry?.status !== 'observed') {
    return {
      footprint_id: `footprint:${captured.identity.native_id}`,
      identity: captured.identity,
      local_frame_id: factUnknown(geometry?.reason || 'footprint_geometry_not_read', identityEvidence[1]),
      pads: [],
      attributes: factUnknown('footprint_library_attributes_not_read'),
      coverage: { pads: unknownCoverage(geometry?.reason || 'footprint_library_pad_definition_not_read') },
      evidence_refs: identityEvidence,
      full_bbox: factUnknown(geometry?.reason || 'footprint_geometry_not_read', identityEvidence[1]),
    };
  }
  if (geometry.value.uuid?.status !== 'observed' || geometry.value.uuid.value !== row.uuid.value) {
    return {
      footprint_id: `footprint:${captured.identity.native_id}`,
      identity: captured.identity,
      local_frame_id: factUnknown('footprint_geometry_identity_mismatch', identityEvidence[1]),
      pads: [],
      attributes: factUnknown('footprint_library_attributes_not_read'),
      coverage: { pads: unknownCoverage('footprint_geometry_identity_mismatch') },
      evidence_refs: identityEvidence,
      full_bbox: factUnknown('footprint_geometry_identity_mismatch', identityEvidence[1]),
    };
  }
  const frameId = `footprint:${captured.identity.native_id}`;
  const geometryEvidence = evidence(documentType, documentInfo.uuid,
    `/details/footprints/${footprintIndex}/geometry`);
  const rows = geometry.value.pads?.status === 'observed' && Array.isArray(geometry.value.pads.value)
    ? geometry.value.pads.value : null;
  const rawFullBounds = geometry.value.fullBBox;
  const fullBoundsEvidence = evidence(documentType, documentInfo.uuid,
    `/details/footprints/${footprintIndex}/geometry/fullBBox`);
  const fullBounds = rawFullBounds?.status === 'observed' && rawFullBounds.value &&
    typeof rawFullBounds.value === 'object' &&
    ['minX', 'minY', 'maxX', 'maxY'].every(key => Number.isFinite(rawFullBounds.value[key])) &&
    rawFullBounds.value.minX <= rawFullBounds.value.maxX &&
    rawFullBounds.value.minY <= rawFullBounds.value.maxY
    ? factObserved(Object.fromEntries(Object.entries({
      minX: rawFullBounds.value.minX, minY: rawFullBounds.value.minY,
      maxX: rawFullBounds.value.maxX, maxY: rawFullBounds.value.maxY,
    }).map(([key, value]) => [key, { value: String(value), unit: 'mil' }])), fullBoundsEvidence)
    : factUnknown(rawFullBounds?.reason || 'footprint_full_bbox_not_observed', fullBoundsEvidence);
  const pads = [];
  const seenIds = new Set();
  let identityComplete = rows !== null;
  for (const [index, pad] of (rows || []).entries()) {
    const mapped = footprintPadDefinition(pad, index, footprintIndex, documentType, documentInfo, frameId, evidence);
    if (!mapped || seenIds.has(mapped.pad_id)) {
      identityComplete = false;
      continue;
    }
    seenIds.add(mapped.pad_id);
    pads.push(mapped);
  }
  return {
    footprint_id: `footprint:${captured.identity.native_id}`,
    identity: captured.identity,
    local_frame_id: factObserved(frameId, geometryEvidence),
    pads,
    attributes: factUnknown('footprint_library_attributes_not_read'),
    coverage: { pads: identityComplete ? exactCoverage(pads.length)
      : partialCoverage(rows?.length ?? null, pads.length, 'footprint_pad_identity_incomplete') },
    evidence_refs: [...identityEvidence, geometryEvidence],
    full_bbox: fullBounds,
    frame: {
      frame_id: frameId,
      kind: 'footprint_local',
      unit: 'mil',
      handedness: factUnknown('footprint_frame_handedness_not_verified', geometryEvidence),
      parent_id: null,
      to_parent: null,
      evidence_refs: [geometryEvidence],
    },
  };
}

/**
 * Convert the explicitly observed capture subset to PCB-IR V1.
 *
 * This is a conservative, lossy projection, not a replacement for the native
 * capture. Facts without proven units, frames, library identities or complete
 * membership remain unknown. Evidence binds to the bounded API capture digest,
 * never to native project-file bytes.
 */
export async function buildCapturePcbIrV1(snapshot, target) {
  if (snapshot?.status !== 'observed' || target?.adapter_id !== ADAPTER ||
    !Array.isArray(target.documents) || typeof target.target_sha256 !== 'string') {
    throw new Error('PCB-IR 生成需要有效的当前工程捕获和目标摘要。');
  }
  const expectedTarget = await targetForSnapshot(snapshot);
  if (canonicalJson(target) !== canonicalJson(expectedTarget)) {
    throw new Error('PCB-IR 目标摘要与本次捕获不匹配；请重新读取当前文档。');
  }
  const projectField = snapshot.project;
  const documentField = snapshot.currentDocument;
  const boardField = snapshot.board;
  if (projectField?.status !== 'observed' || documentField?.status !== 'observed' || boardField?.status !== 'observed') {
    throw new Error('PCB-IR 生成需要已观测的工程、文档与 Board 关系。');
  }

  const projectInfo = projectField.value;
  const documentInfo = documentField.value;
  const boardInfo = boardField.value;
  const currentDoc = target.documents.find(item => item.native_id === documentInfo.uuid);
  if (!currentDoc || !/^[0-9a-f]{64}$/.test(currentDoc.capture_sha256) || currentDoc.source_sha256 !== null) {
    throw new Error('目标合同没有为当前文档提供有效的捕获摘要和显式未知的原始文件摘要。');
  }
  const documentType = documentInfo.documentType === 1 ? 'schematic_page'
    : documentInfo.documentType === 3 ? 'pcb' : null;
  if (!documentType) throw new Error('当前文档类型无法映射到 PCB-IR V1。');

  const artifactSha = currentDoc.capture_sha256;
  const captureId = `api-capture-${artifactSha.slice(0, 24)}`;
  const evidence = (nativeDocType, nativeDocId, fieldPath) => ({
    artifact_sha256: artifactSha,
    adapter_id: ADAPTER,
    editor_version: UNKNOWN_EDITOR_VERSION,
    capture_id: captureId,
    native_document: nativeIdentity(nativeDocType, nativeDocId),
    field_path: fieldPath,
    native_object_id: null,
  });
  const boardEvidence = evidence(documentType, documentInfo.uuid, '/board');
  const projectEvidence = evidence(documentType, documentInfo.uuid, '/project');

  const projectId = projectInfo.uuid;
  const boardNativeId = boardInfo.identity.value;
  const boardId = `board:${boardNativeId}`;
  const schematicNativeId = boardInfo.schematicUuid.value;
  const pcbNativeId = boardInfo.pcbUuid.value;
  const schematicDocumentId = `schematic:${schematicNativeId}`;
  const schematicIdentity = nativeIdentity('schematic', schematicNativeId);
  const pageId = `page:${documentInfo.uuid}`;
  const isSchematic = documentInfo.documentType === 1;
  const isPcb = documentInfo.documentType === 3;

  const boardInventoryFact = snapshot.details?.boardInventory;
  const boardInventoryRows = boardInventoryFact?.status === 'observed' && Array.isArray(boardInventoryFact.value)
    ? boardInventoryFact.value : null;
  const boardRelationRows = boardInventoryRows?.flatMap((row, index) => {
    const parentProject = row?.parentProjectUuid;
    if (parentProject?.status !== 'observed' || parentProject.value !== projectId) return [];
    const relationEvidence = evidence(documentType, documentInfo.uuid, `/details/boardInventory/${index}`);
    const fieldEvidence = field => evidence(documentType, documentInfo.uuid,
      `/details/boardInventory/${index}/${field}`);
    const identityFact = (fact, type, field, reason) =>
      fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.length > 0
        ? factObserved(nativeIdentity(type, fact.value), fieldEvidence(field))
        : factUnknown(fact?.reason || reason, fieldEvidence(field));
    const pageCount = row.schematicPageCount?.status === 'observed' &&
      Number.isSafeInteger(row.schematicPageCount.value) && row.schematicPageCount.value >= 0
      ? factObserved(row.schematicPageCount.value, fieldEvidence('schematicPageCount'))
      : factUnknown(row.schematicPageCount?.reason || 'schematic_page_count_not_observed',
        fieldEvidence('schematicPageCount'));
    return [{
      name: capturedFact(row.name, fieldEvidence('name')),
      parent_project: factObserved(nativeIdentity('project', projectId), fieldEvidence('parentProjectUuid')),
      schematic_document: identityFact(row.schematicUuid, 'schematic', 'schematicUuid',
        'board_schematic_identity_not_observed'),
      schematic_page_count: pageCount,
      schematic_page_uuids: capturedFact(row.schematicPageUuids, fieldEvidence('schematicPageUuids')),
      pcb_document: identityFact(row.pcbUuid, 'pcb', 'pcbUuid', 'board_pcb_identity_not_observed'),
      current_focus: capturedFact(row.current, fieldEvidence('current')),
      evidence_refs: [relationEvidence],
    }];
  }) || null;
  const boardRelationCoverage = boardRelationRows === null
    ? unknownCoverage(boardInventoryFact?.reason || 'board_relation_inventory_not_observed')
    : partialCoverage(null, boardRelationRows.length,
      'only_board_relations_with_confirmed_project_ownership_are_retained');

  const schematicPageComponents = [];
  const schematicNoConnects = [];
  const schematicPinNetNames = new Map();
  let schematicPinNetFactsComplete = true;
  const componentIdsSeen = new Set();
  const schematicComponentIds = new Set();
  let componentInventoryConsistent = snapshot.statistics.components?.status === 'observed' &&
    snapshot.statistics.components.value.count === componentRows(snapshot).length;
  for (const nativeComponent of componentRows(snapshot)) {
    const componentId = usableNativeId(nativeComponent.primitiveId);
    if (!componentId || schematicComponentIds.has(componentId)) {
      componentInventoryConsistent = false;
      continue;
    }
    schematicComponentIds.add(componentId);
  }
  const pinGroups = new Map();
  const pinIdsSeen = new Set();
  let pinInventoryConsistent = componentInventoryConsistent &&
    snapshot.statistics.logicalPins?.status === 'observed' &&
    snapshot.statistics.logicalPins.value.count === pinRows(snapshot).length;
  for (const [index, pin] of pinRows(snapshot).entries()) {
    const owner = usableNativeId(pin.componentPrimitiveId);
    const pinId = usableNativeId(pin.primitiveId);
    if (!owner || !schematicComponentIds.has(owner) || !pinId || pinIdsSeen.has(pinId)) {
      pinInventoryConsistent = false;
      continue;
    }
    pinIdsSeen.add(pinId);
    const group = pinGroups.get(owner) || [];
    group.push({ pin, index });
    pinGroups.set(owner, group);
  }

  if (isSchematic) {
    for (const [componentIndex, nativeComponent] of componentRows(snapshot).entries()) {
      const primitiveId = usableNativeId(nativeComponent.primitiveId);
      if (!primitiveId || componentIdsSeen.has(primitiveId)) continue;
      componentIdsSeen.add(primitiveId);
      const componentEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, 'primitiveId'));
      const pins = [];
      const pinsSeen = new Set();
      const group = pinGroups.get(primitiveId) || [];
      for (const { pin, index: pinIndex } of group) {
        const pinId = usableNativeId(pin.primitiveId);
        if (!pinId || pinsSeen.has(pinId)) continue;
        pinsSeen.add(pinId);
        const pinEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('pins', pinIndex, 'primitiveId'));
        const logicalNumber = pin.number?.status === 'observed' && typeof pin.number.value === 'string'
          ? factObserved(pin.number.value, evidence(documentType, documentInfo.uuid, apiFieldPath('pins', pinIndex, 'number')))
          : factUnknown(pin.number?.reason || 'pin_number_type_or_value_unavailable');
        const pinName = observedString(pin.name, evidence(documentType, documentInfo.uuid, apiFieldPath('pins', pinIndex, 'name')));
        const nc = observedBoolean(pin.noConnect, evidence(documentType, documentInfo.uuid, apiFieldPath('pins', pinIndex, 'noConnect')));
        const pinNetEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('pins', pinIndex, 'net'));
        const pinNet = capturedNetReference(pin.net, pinNetEvidence);
        const differentialPairEvidence = evidence(documentType, documentInfo.uuid,
          apiFieldPath('pins', pinIndex, 'differentialPairClass'));
        const differentialPairClass = pin.differentialPairClass?.status === 'observed' &&
          typeof pin.differentialPairClass.value === 'string' && pin.differentialPairClass.value.trim()
          ? factObserved(pin.differentialPairClass.value, differentialPairEvidence)
          : factUnknown(pin.differentialPairClass?.reason || 'differential_pair_class_not_observed',
            differentialPairEvidence);
        if (pinNet.status !== 'observed') schematicPinNetFactsComplete = false;
        if (pinNet.status === 'observed' && typeof pin.net.value === 'string' && !schematicPinNetNames.has(pin.net.value)) {
          schematicPinNetNames.set(pin.net.value, pinNetEvidence);
        }
        const row = {
          pin_id: pinId,
          logical_number: logicalNumber,
          name: pinName,
          net_id: pinNet,
          differential_pair_class: differentialPairClass,
          explicit_no_connect: nc,
          evidence_refs: [pinEvidence],
        };
        pins.push(row);
        if (nc.status === 'observed' && nc.value === true) {
          schematicNoConnects.push({
            no_connect_id: `nc:${primitiveId}:${pinId}`,
            schematic_document_id: schematicDocumentId,
            component_id: primitiveId,
            pin_id: pinId,
            evidence_refs: [pinEvidence],
          });
        }
      }
      const nativePinCount = group.length;
      const pinCoverage = pinInventoryConsistent && pins.length === nativePinCount
        ? exactCoverage(nativePinCount)
        : partialCoverage(nativePinCount, pins.length, 'pin_inventory_or_native_identity_incomplete');
      schematicPageComponents.push({
        component_id: primitiveId,
        identity: nativeIdentity('schematic_component', primitiveId),
        reference: observedString(nativeComponent.designator, evidence(documentType, documentInfo.uuid,
          apiFieldPath('components', componentIndex, 'designator'))),
        symbol_identity: factUnknown('symbol_library_identity_not_read'),
        device_identity: factUnknown('device_library_identity_not_read'),
        pose: factUnknown('schematic_pose_units_and_convention_not_mapped'),
        pins,
        coverage: { pins: pinCoverage },
        evidence_refs: [componentEvidence],
        native_attributes: nativeComponentAttributes(nativeComponent, field =>
          evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, field))),
      });
    }
  }

  const schematicPages = isSchematic ? [{
    page_id: pageId,
    identity: nativeIdentity('schematic_page', documentInfo.uuid),
    frame_id: factUnknown('schematic_page_frame_not_read'),
    components: schematicPageComponents,
    coverage: {
      components: snapshot.statistics.components?.status === 'observed' &&
        schematicPageComponents.length === snapshot.statistics.components.value.count
        ? exactCoverage(schematicPageComponents.length)
        : partialCoverage(snapshot.statistics.components?.value?.count ?? null, schematicPageComponents.length,
          'current_page_component_identity_incomplete'),
    },
    evidence_refs: [evidence(documentType, documentInfo.uuid, '/details/components')],
  }] : [];

  const schematicDocument = {
    document_id: schematicDocumentId,
    identity: schematicIdentity,
    pages: schematicPages,
    coverage: {
      pages: isSchematic
        ? partialCoverage(null, 1, 'only_current_schematic_page_is_read; other_pages_not_loaded')
        : unknownCoverage('schematic_pages_not_read_without_changing_eda_focus'),
    },
    evidence_refs: [boardEvidence],
  };

  const knownNetGroups = new Map();
  const duplicateNetNames = new Set();
  if (isPcb && snapshot.statistics.nets?.status === 'observed') {
    for (const row of netRows(snapshot)) {
      if (row.name?.status !== 'observed' || typeof row.name.value !== 'string' || !row.name.value) continue;
      const members = knownNetGroups.get(row.name.value);
      if (members) duplicateNetNames.add(row.name.value);
      else knownNetGroups.set(row.name.value, []);
    }
  }

  const padIdCounts = new Map();
  const indexedPadRows = padRows(snapshot).map((pad, index) => {
    const primitiveId = usableNativeId(pad?.primitiveId);
    if (primitiveId) padIdCounts.set(primitiveId, (padIdCounts.get(primitiveId) || 0) + 1);
    return { pad, index, primitiveId };
  });

  const mappedBoardComponents = [];
  const mappedPadIds = new Set();
  const unassignedPads = [];
  let mappedBoardComponentCount = 0;
  const componentNativeIdCounts = new Map();
  const libraryIdentitiesByComponent = new Map();
  const deviceDefinitions = new Map();
  const footprintDefinitions = new Map();
  const observedFootprintsByDevice = new Map();
  const footprintGeometryByIdentity = new Map();
  const mappedLayers = [];
  const layerIds = new Set();
  const reportedCopperLayerCount = snapshot.statistics.copperLayers?.status === 'observed'
    ? snapshot.statistics.copperLayers.value?.count : null;
  let layerInventoryComplete = Number.isInteger(reportedCopperLayerCount) && reportedCopperLayerCount >= 0;
  if (isPcb) {
    for (const [index, row] of layerRows(snapshot).entries()) {
      const rawLayerId = row.id?.status === 'observed' ? row.id.value : null;
      const validLayerId = typeof rawLayerId === 'string'
        ? rawLayerId.length > 0
        : typeof rawLayerId === 'number' && Number.isSafeInteger(rawLayerId);
      const id = validLayerId ? String(rawLayerId) : '';
      if (!id || layerIds.has(id)) {
        layerInventoryComplete = false;
        continue;
      }
      layerIds.add(id);
      const type = row.type?.status === 'observed' && typeof row.type.value === 'string' ? row.type.value : null;
      const layerStatus = row.layerStatus?.status === 'observed' ? row.layerStatus.value : null;
      mappedLayers.push({
        layer_id: id,
        name: observedString(row.name, evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'name'))),
        kind: type ? factObserved(type, evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'type'))) : factUnknown('layer_type_not_observed'),
        copper: type
          ? factObserved(type === 'SIGNAL' || type === 'PLANE', evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'type')))
          : factUnknown('layer_type_not_observed'),
        enabled: [0, 1, 2].includes(layerStatus)
          ? factObserved(layerStatus !== 0, evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'layerStatus')))
          : factUnknown('layer_status_not_observed'),
        frame_id: factUnknown('layer_coordinate_frame_not_read'),
        evidence_refs: [evidence(documentType, documentInfo.uuid, apiFieldPath('layers', index, 'id'))],
      });
      if (!type || !['SIGNAL', 'PLANE', 'SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK', 'ASSEMBLY', 'OTHER', 'CUSTOM'].includes(type) ||
        ![0, 1, 2].includes(layerStatus)) layerInventoryComplete = false;
    }
    if (mappedLayers.length !== layerRows(snapshot).length) layerInventoryComplete = false;
    const observedCopperLayerCount = mappedLayers.filter(layer =>
      layer.copper.status === 'observed' && layer.copper.value === true &&
      layer.enabled.status === 'observed' && layer.enabled.value === true).length;
    if (observedCopperLayerCount !== reportedCopperLayerCount) layerInventoryComplete = false;
  }
  const activeCopperLayers = layerInventoryComplete
    ? layerRows(snapshot).flatMap((row, index) => {
      const type = row.type?.status === 'observed' ? row.type.value : null;
      const layerStatus = row.layerStatus?.status === 'observed' ? row.layerStatus.value : null;
      return (type === 'SIGNAL' || type === 'PLANE') && [1, 2].includes(layerStatus)
        ? [{ id: String(row.id.value), index }] : [];
    })
    : [];
  for (const [index, row] of footprintRows(snapshot).entries()) {
    const libraryUuid = usableNativeId(row?.libraryUuid);
    const uuid = usableNativeId(row?.uuid);
    if (libraryUuid && uuid) {
      const identity = nativeIdentity('footprint', JSON.stringify([libraryUuid, uuid]));
      footprintGeometryByIdentity.set(JSON.stringify(identity), { row, index });
    }
  }
  if (isPcb) {
    for (const [componentIndex, row] of componentRows(snapshot).entries()) {
      const device = capturedLibraryIdentity(row, componentIndex, 'libraryComponent', 'device', documentType, documentInfo, evidence);
      const footprint = capturedLibraryIdentity(row, componentIndex, 'footprint', 'footprint', documentType, documentInfo, evidence);
      libraryIdentitiesByComponent.set(componentIndex, { device, footprint });
      if (device.identity) {
        const key = JSON.stringify(device.identity);
        if (!deviceDefinitions.has(key)) deviceDefinitions.set(key, device);
      }
      if (footprint.identity) {
        const key = JSON.stringify(footprint.identity);
        if (!footprintDefinitions.has(key)) {
          const geometry = footprintGeometryByIdentity.get(key);
          footprintDefinitions.set(key, { ...footprint, geometryRow: geometry?.row || null,
            footprintIndex: geometry?.index ?? -1 });
        }
      }
      if (device.identity && footprint.identity) {
        const deviceKey = JSON.stringify(device.identity);
        const footprintKey = JSON.stringify(footprint.identity);
        if (!observedFootprintsByDevice.has(deviceKey)) observedFootprintsByDevice.set(deviceKey, new Map());
        observedFootprintsByDevice.get(deviceKey).set(footprintKey, footprint);
      }
    }
  }
  for (const row of componentRows(snapshot)) {
    const id = usableNativeId(row.primitiveId);
    if (id) componentNativeIdCounts.set(id, (componentNativeIdCounts.get(id) || 0) + 1);
  }
  if (isPcb) {
    for (const [componentIndex, nativeComponent] of componentRows(snapshot).entries()) {
      const primitiveId = usableNativeId(nativeComponent.primitiveId);
      if (!primitiveId || componentNativeIdCounts.get(primitiveId) !== 1) continue;
      mappedBoardComponentCount += 1;
      const libraryIdentities = libraryIdentitiesByComponent.get(componentIndex);
      const deviceIdentity = libraryIdentities?.device;
      const footprintIdentity = libraryIdentities?.footprint;
      const componentEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, 'primitiveId'));
      const componentPadRows = indexedPadRows
        .filter(({ pad }) => pad.componentPrimitiveId?.status === 'observed' &&
          pad.componentPrimitiveId.value === primitiveId);
      const nativePads = componentPadRows
        .filter(({ primitiveId: padPrimitiveId }) => padPrimitiveId && padIdCounts.get(padPrimitiveId) === 1);
      const pads = [];
      for (const { pad, index: padIndex } of nativePads) {
        const padId = usableNativeId(pad.primitiveId);
        if (!padId || mappedPadIds.has(padId)) continue;
        mappedPadIds.add(padId);
        const physicalPad = buildPhysicalPad(pad, padIndex, documentType, documentInfo, evidence,
          knownNetGroups, duplicateNetNames, layerRows(snapshot), layerInventoryComplete, activeCopperLayers);
        pads.push(physicalPad);
        const netName = pad.net?.status === 'observed' && typeof pad.net.value === 'string' && pad.net.value
          ? pad.net.value : null;
        if (netName && knownNetGroups.has(netName) && !duplicateNetNames.has(netName)) {
          knownNetGroups.get(netName).push({
            kind: 'physical_pad',
            component_id: primitiveId,
            terminal_id: padId,
            evidence_refs: physicalPad.evidence_refs,
          });
        }
      }
      mappedBoardComponents.push({
        component_id: primitiveId,
        identity: nativeIdentity('pcb_component', primitiveId),
        reference: observedString(nativeComponent.designator, evidence(documentType, documentInfo.uuid,
          apiFieldPath('components', componentIndex, 'designator'))),
        schematic_component_id: factUnknown('schematic_to_pcb_component_identity_not_proven'),
        symbol_identity: factUnknown('symbol_library_identity_not_read'),
        device_identity: deviceIdentity?.identity
          ? { status: 'observed', value: deviceIdentity.identity, evidence_refs: deviceIdentity.evidenceRefs, limitation_codes: [] }
          : { status: 'unknown', evidence_refs: deviceIdentity?.evidenceRefs || [],
            limitation_codes: [deviceIdentity?.reason || 'device_library_identity_not_read'] },
        footprint_identity: footprintIdentity?.identity
          ? { status: 'observed', value: footprintIdentity.identity, evidence_refs: footprintIdentity.evidenceRefs, limitation_codes: [] }
          : { status: 'unknown', evidence_refs: footprintIdentity?.evidenceRefs || [],
            limitation_codes: [footprintIdentity?.reason || 'footprint_library_identity_not_read'] },
        pose: factUnknown('component_coordinate_units_frame_and_mirror_convention_not_verified'),
        native_pose_json: nativeComponentPoseJson(nativeComponent, field =>
          evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, field))),
        locked: observedBoolean(nativeComponent.primitiveLock, evidence(documentType, documentInfo.uuid,
          apiFieldPath('components', componentIndex, 'primitiveLock'))),
        fixed: factUnknown('component_fixed_state_not_read'),
        pins: [],
        pads,
        native_attributes: nativeComponentAttributes(nativeComponent, field =>
          evidence(documentType, documentInfo.uuid, apiFieldPath('components', componentIndex, field))),
        coverage: {
          pins: unknownCoverage('logical_pin_to_physical_pad_mapping_not_provided_by_current_api_capture'),
          pads: partialCoverage(componentPadRows.length, pads.length, 'pad_owner_or_native_identity_may_be_incomplete'),
        },
        evidence_refs: [componentEvidence],
      });
    }

    for (const { pad, index: padIndex, primitiveId: padId } of indexedPadRows) {
      if (!padId || padIdCounts.get(padId) !== 1 || mappedPadIds.has(padId)) continue;
      const owner = usableNativeId(pad.componentPrimitiveId);
      const ownerReason = owner
        ? componentNativeIdCounts.get(owner) > 1 ? 'pad_owner_component_identity_ambiguous'
          : componentNativeIdCounts.has(owner) ? 'pad_owner_component_not_mapped'
            : 'pad_owner_component_not_present'
        : pad.componentPrimitiveId?.reason || pad.parentComponentPrimitiveId?.reason || 'pad_owner_not_observed';
      const parentEvidence = evidence(documentType, documentInfo.uuid,
        apiFieldPath('pads', padIndex, 'parentComponentPrimitiveId'));
      const reportedParent = pad.parentComponentPrimitiveId?.status === 'observed' &&
        typeof pad.parentComponentPrimitiveId.value === 'string'
        ? factObserved(pad.parentComponentPrimitiveId.value, parentEvidence)
        : factUnknown(pad.parentComponentPrimitiveId?.reason || 'native_parent_component_id_not_observed', parentEvidence);
      const ownerEvidence = evidence(documentType, documentInfo.uuid,
        apiFieldPath('pads', padIndex, 'componentPrimitiveId'));
      mappedPadIds.add(padId);
      unassignedPads.push({
        pad: buildPhysicalPad(pad, padIndex, documentType, documentInfo, evidence, knownNetGroups,
          duplicateNetNames, layerRows(snapshot)),
        reported_parent_component_primitive_id: reportedParent,
        owner_resolution: factUnknown(ownerReason, ownerEvidence),
      });
    }
  }

  const nets = [];
  const netClassMembershipByName = new Map();
  let netClassInventoryEvidence = null;
  let netClassInventoryValid = false;
  let netClassInvalidReason = snapshot.statistics.netClasses?.status === 'unknown'
    ? snapshot.statistics.netClasses.reason || 'net_class_inventory_not_observed'
    : 'net_class_inventory_invalid';
  if (isPcb) {
    const netClassStatistic = snapshot.statistics.netClasses;
    const netClassRows = snapshot.details?.netClasses;
    const boardNetRows = netRows(snapshot);
    const boardNetStatistic = snapshot.statistics.nets;
    const boardNetInventoryComplete = boardNetStatistic?.status === 'observed' &&
      Number.isSafeInteger(boardNetStatistic.value?.count) && boardNetStatistic.value.count === boardNetRows.length &&
      isDenseArray(boardNetRows) && boardNetRows.every(row => row?.name?.status === 'observed' &&
        typeof row.name.value === 'string' && row.name.value.length > 0);
    const boardNetNameCounts = new Map();
    if (boardNetInventoryComplete) {
      for (const row of boardNetRows) {
        boardNetNameCounts.set(row.name.value, (boardNetNameCounts.get(row.name.value) || 0) + 1);
      }
    }
    const names = new Set();
    let memberCount = 0;
    if (netClassStatistic?.status === 'observed' && Array.isArray(netClassRows) &&
      isDenseArray(netClassRows) &&
      netClassRows.length <= MAX_EXPLICIT_NET_CLASSES &&
      Number.isSafeInteger(netClassStatistic.value?.count) && netClassStatistic.value.count === netClassRows.length &&
      Number.isSafeInteger(netClassStatistic.value?.memberCount)) {
      netClassInventoryValid = true;
      netClassInventoryEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('netClasses'));
      for (const [classIndex, netClass] of netClassRows.entries()) {
        if (!netClass || typeof netClass.name !== 'string' || !netClass.name ||
          netClass.name.length > MAX_EXPLICIT_NET_CLASS_NAME_LENGTH || names.has(netClass.name) ||
          !Array.isArray(netClass.nets) || netClass.nets.length > MAX_EXPLICIT_NET_CLASS_MEMBERS ||
          !isBoundedNonEmptyStringArray(netClass.nets, MAX_EXPLICIT_NET_CLASS_NAME_LENGTH) ||
          new Set(netClass.nets).size !== netClass.nets.length) {
          netClassInventoryValid = false;
          break;
        }
        names.add(netClass.name);
        memberCount += netClass.nets.length;
        if (memberCount > MAX_EXPLICIT_NET_CLASS_MEMBERS) {
          netClassInventoryValid = false;
          break;
        }
        const classEvidence = evidence(documentType, documentInfo.uuid,
          apiFieldPath('netClasses', classIndex, 'nets'));
        for (const name of netClass.nets) {
          if (!boardNetInventoryComplete || boardNetNameCounts.get(name) !== 1) {
            netClassInventoryValid = false;
            netClassInvalidReason = 'net_class_member_not_uniquely_mapped';
            break;
          }
          const current = netClassMembershipByName.get(name) || { names: [], evidence: [] };
          current.names.push(netClass.name);
          current.evidence.push(classEvidence);
          netClassMembershipByName.set(name, current);
        }
        if (!netClassInventoryValid) break;
      }
      if (memberCount !== netClassStatistic.value.memberCount) netClassInventoryValid = false;
    }
    if (!netClassInventoryValid) netClassMembershipByName.clear();
  }
  const explicitNetClassNamesFact = (name, netEvidence) => {
    if (!netClassInventoryValid) return factUnknown(
      snapshot.statistics.netClasses?.reason || netClassInvalidReason, netEvidence);
    const membership = netClassMembershipByName.get(name);
    return factDerived(membership?.names || [], membership?.evidence?.length
      ? [netEvidence, ...membership.evidence] : [netEvidence, netClassInventoryEvidence],
    ['explicit_net_class_membership_only_default_class_and_rule_dimensions_not_inferred']);
  };
  if (isPcb && snapshot.statistics.nets?.status === 'observed') {
    for (const [index, row] of netRows(snapshot).entries()) {
      const name = row.name?.status === 'observed' && typeof row.name.value === 'string' ? row.name.value : '';
      if (!name || duplicateNetNames.has(name)) continue;
      const netEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('nets', index, 'name'));
      const netLengthEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('nets', index, 'length'));
      const members = knownNetGroups.get(name) || [];
      const rawLength = row.length;
      let nativeLengthJson;
      if (rawLength?.status !== 'observed') {
        nativeLengthJson = factUnknown(rawLength?.reason || 'native_net_length_not_observed', netLengthEvidence);
      } else if ((typeof rawLength.value === 'number' && Number.isFinite(rawLength.value)) ||
        typeof rawLength.value === 'string' || rawLength.value === null) {
        try {
          const serialized = JSON.stringify(rawLength.value);
          nativeLengthJson = typeof serialized === 'string' && serialized.length <= 128
            ? factObserved(serialized, netLengthEvidence)
            : factUnknown('native_net_length_not_bounded_scalar_json', netLengthEvidence);
        } catch {
          nativeLengthJson = factUnknown('native_net_length_not_bounded_scalar_json', netLengthEvidence);
        }
      } else {
        nativeLengthJson = factUnknown('native_net_length_not_scalar_json', netLengthEvidence);
      }
      nets.push({
        net_id: `net:${name}`,
        identity: nativeIdentity('pcb_net_name', name),
        name: factObserved(name, netEvidence),
        members,
        member_coverage: partialCoverage(null, members.length, 'logical_pin_and_non_component_membership_not_read'),
        evidence_refs: [netEvidence],
        native_length_json: nativeLengthJson,
        explicit_net_class_names: explicitNetClassNamesFact(name, netEvidence),
      });
    }
  }
  if (isSchematic) {
    const schematicNetNames = new Map();
    for (const [index, row] of netRows(snapshot).entries()) {
      const name = row.name?.status === 'observed' && typeof row.name.value === 'string' ? row.name.value : '';
      if (name && !schematicNetNames.has(name)) {
        schematicNetNames.set(name, evidence(documentType, documentInfo.uuid, apiFieldPath('nets', index, 'name')));
      }
    }
    for (const [name, pinEvidence] of schematicPinNetNames) {
      if (!schematicNetNames.has(name)) schematicNetNames.set(name, pinEvidence);
    }
    for (const [name, netEvidence] of schematicNetNames) {
      nets.push({
        net_id: `net:${name}`,
        identity: nativeIdentity('schematic_net_name', name),
        name: factObserved(name, netEvidence),
        members: [],
        member_coverage: partialCoverage(null, 0, 'board_pin_pad_membership_not_read'),
        evidence_refs: [netEvidence],
      });
    }
  }

  const noConnectCoverage = isSchematic
    ? partialCoverage(snapshot.statistics.explicitNoConnects?.status === 'observed'
      ? snapshot.statistics.explicitNoConnects.value.count : null,
    schematicNoConnects.length, 'only_current_schematic_page_is_read')
    : unknownCoverage('explicit_schematic_no_connects_not_read_without_switching_focus');
  const boardComponentsCoverage = isPcb
    ? (snapshot.statistics.components?.status === 'observed' &&
      mappedBoardComponentCount === snapshot.statistics.components.value.count
      ? exactCoverage(mappedBoardComponentCount)
      : partialCoverage(snapshot.statistics.components?.value?.count ?? null, mappedBoardComponentCount,
        'component_native_identity_incomplete'))
    : unknownCoverage('pcb_component_inventory_not_read_without_switching_focus');
  const boardNetCoverage = isPcb && snapshot.statistics.nets?.status === 'observed'
    ? (nets.length === snapshot.statistics.nets.value.count
      ? exactCoverage(nets.length)
      : partialCoverage(snapshot.statistics.nets.value.count, nets.length, 'net_names_missing_or_duplicated'))
    : isSchematic
      ? partialCoverage(null, nets.length, schematicPinNetFactsComplete && pinInventoryConsistent
        ? 'only_current_schematic_page_net_names_read; board_net_membership_incomplete'
        : 'schematic_pin_net_mapping_or_board_membership_incomplete')
      : unknownCoverage('pcb_net_inventory_not_read_without_switching_focus');
  const physicalPadStatistic = snapshot.statistics.physicalPads;
  const boardPadCoverage = isPcb
    ? physicalPadStatistic?.status === 'observed' &&
      physicalPadStatistic.value?.count === mappedPadIds.size
      ? exactCoverage(mappedPadIds.size)
      : partialCoverage(physicalPadStatistic?.status === 'observed'
        ? physicalPadStatistic.value?.count ?? null : null, mappedPadIds.size,
      physicalPadStatistic?.status === 'observed'
        ? 'physical_pad_identity_or_inventory_count_incomplete'
        : 'physical_pad_inventory_not_observed')
    : unknownCoverage('pcb_physical_pads_not_read_without_switching_focus');
  const layerCoverage = !isPcb
    ? unknownCoverage('layer_inventory_not_read_without_pcb_focus')
    : layerInventoryComplete
      ? exactCoverage(mappedLayers.length)
      : partialCoverage(layerRows(snapshot).length || null, mappedLayers.length,
        'layer_inventory_or_layer_identity_incomplete');
  const mappedBoardPrimitives = [];
  const primitiveIds = new Set();
  const nativeBoardFrameId = `board:${boardId}:pcb-native`;
  const primitiveKindByCaptureKind = {
    line: 'track', arc: 'arc', via: 'via', board_outline: 'board_outline', copper_pour: 'copper_region',
    poured_copper: 'copper_region',
  };
  const netIdByName = new Map(nets.map(net => [net.name.value, net.net_id]));
  const nativePrimitiveRows = [
    ...copperPrimitiveRows(snapshot).map((row, index) => ({ row, index, source: 'copperPrimitives' })),
    ...(Array.isArray(snapshot.details?.pouredCopperRegions) ? snapshot.details.pouredCopperRegions : [])
      .map((row, index) => ({ row: { ...row, kind: 'poured_copper' }, index, source: 'pouredCopperRegions' })),
  ];
  for (const { row, index, source } of nativePrimitiveRows) {
    const nativeId = usableNativeId(row.primitiveId);
    // Keep generated fill records separate from the editable pour boundary, even if IDs coincide.
    const primitiveId = nativeId && source === 'pouredCopperRegions' ? `poured:${nativeId}` : nativeId;
    const kind = primitiveKindByCaptureKind[row.kind];
    if (!isPcb || !primitiveId || !kind || primitiveIds.has(primitiveId)) continue;
    primitiveIds.add(primitiveId);
    const primitiveEvidence = evidence(documentType, documentInfo.uuid,
      apiFieldPath(source, index, 'primitiveId'));
    const rawLayerId = row.layer?.status === 'observed' && ['string', 'number'].includes(typeof row.layer.value)
      ? String(row.layer.value) : null;
    const layerId = rawLayerId && layerIds.has(rawLayerId) ? rawLayerId : null;
    const netName = row.net?.status === 'observed' && typeof row.net.value === 'string' && row.net.value
      ? row.net.value : null;
    const netId = netName && !duplicateNetNames.has(netName) ? netIdByName.get(netName) : null;
    const rawGeometryJson = nativeGeometryJson(row);
    const locked = row.kind === 'poured_copper'
      ? factUnknown('poured_primitive_lock_not_exposed')
      : observedBoolean(row.primitiveLock, evidence(documentType, documentInfo.uuid,
        apiFieldPath(source, index, 'primitiveLock')));
    const geometryEvidence = (nativeGeometryFieldsByKind[row.kind] || []).map(field =>
      evidence(documentType, documentInfo.uuid, apiFieldPath(source, index, field)));
    mappedBoardPrimitives.push({
      primitive_id: primitiveId,
      kind,
      geometry: nativePrimitiveGeometry(row, source, index, documentType, documentInfo,
        nativeBoardFrameId, evidence),
      native_geometry_json: rawGeometryJson === null
        ? { status: 'unknown', evidence_refs: geometryEvidence, limitation_codes: ['native_geometry_payload_exceeds_65536_bytes'] }
        : { status: 'observed', value: rawGeometryJson, evidence_refs: geometryEvidence,
          limitation_codes: ['raw_native_geometry_only_units_and_frame_unknown'] },
      layer_ids: layerId
        ? factObserved([layerId], evidence(documentType, documentInfo.uuid, apiFieldPath(source, index, 'layer')))
        : factUnknown('primitive_layer_not_resolved_to_observed_board_layer'),
      net_id: netId
        ? factObserved({ net_id: netId }, evidence(documentType, documentInfo.uuid, apiFieldPath(source, index, 'net')))
        : factUnknown('primitive_net_not_resolved_to_one_unique_observed_net'),
      locked,
      ...(row.kind === 'copper_pour' ? { native_kind: 'Pour' }
        : row.kind === 'poured_copper' ? { native_kind: 'Poured' } : {}),
      evidence_refs: [primitiveEvidence],
    });
  }
  const inventoryRows = primitiveInventoryRows(snapshot);
  const inventoryStatistic = snapshot.statistics?.primitiveInventory;
  const inventoryIdsByType = new Map();
  const inventoryIds = new Set();
  let inventoryRowsComplete = inventoryStatistic?.status === 'observed' &&
    Number.isSafeInteger(inventoryStatistic.value?.count) &&
    inventoryStatistic.value.count === inventoryRows.length;
  for (const row of inventoryRows) {
    if (!row || typeof row.primitiveId !== 'string' || !row.primitiveId ||
      !Number.isSafeInteger(row.layerId) || row.layerId < 0 ||
      !['Arc', 'Component', 'Pad', 'ComponentPad', 'Polyline', 'Pour', 'Fill', 'Region',
        'Line', 'Via', 'Dimension', 'Image', 'Object', 'Poured', 'String', 'Attribute'].includes(row.type) ||
      inventoryIds.has(row.primitiveId)) {
      inventoryRowsComplete = false;
      continue;
    }
    inventoryIds.add(row.primitiveId);
    if (!inventoryIdsByType.has(row.type)) inventoryIdsByType.set(row.type, []);
    inventoryIdsByType.get(row.type).push(row);
  }
  const inventoryRowsFor = type => inventoryIdsByType.get(type) || [];
  const factIds = rows => rows.map(row => usableNativeId(row?.primitiveId)).filter(Boolean);
  const sameIds = (left, right) => {
    if (left.length !== right.length) return false;
    const leftIds = new Set(left);
    const rightIds = new Set(right);
    return leftIds.size === left.length && rightIds.size === right.length &&
      [...leftIds].every(id => rightIds.has(id));
  };
  const detailedRowsByType = {
    Line: copperPrimitiveRows(snapshot).filter(row => row.kind === 'line'),
    Arc: copperPrimitiveRows(snapshot).filter(row => row.kind === 'arc'),
    Via: copperPrimitiveRows(snapshot).filter(row => row.kind === 'via'),
    Polyline: copperPrimitiveRows(snapshot).filter(row => row.kind === 'board_outline'),
    Pour: copperPrimitiveRows(snapshot).filter(row => row.kind === 'copper_pour'),
    Poured: Array.isArray(snapshot.details?.pouredCopperRegions) ? snapshot.details.pouredCopperRegions : [],
    Region: constraintRegionRows(snapshot),
  };
  const inventorySpecializedTypesMatch = Object.entries(detailedRowsByType).every(([type, rows]) => {
    const inventoryRowsForType = inventoryRowsFor(type).filter(row => type !== 'Polyline' || row.layerId === 11);
    return sameIds(inventoryRowsForType.map(row => row.primitiveId), factIds(rows));
  });
  const componentInventoryMatches = sameIds(
    inventoryRowsFor('Component').map(row => row.primitiveId), factIds(componentRows(snapshot)));
  const physicalPadInventoryRows = [...inventoryRowsFor('Pad'), ...inventoryRowsFor('ComponentPad')];
  const padInventoryMatches = sameIds(physicalPadInventoryRows.map(row => row.primitiveId),
    padRows(snapshot).map(row => usableNativeId(row?.primitiveId)).filter(Boolean));
  const mappedNativeIds = new Set();
  for (const rows of Object.values(detailedRowsByType)) {
    for (const id of factIds(rows)) mappedNativeIds.add(id);
  }
  for (const [index, row] of inventoryRows.entries()) {
    if (!row || typeof row.primitiveId !== 'string' || !row.primitiveId ||
      typeof row.type !== 'string' || !Number.isSafeInteger(row.layerId) || row.layerId < 0) continue;
    if (row.type === 'Component' || row.type === 'Pad' || row.type === 'ComponentPad') continue;
    const hasDetailedMapping = ['Line', 'Arc', 'Via', 'Polyline', 'Pour', 'Poured'].includes(row.type) &&
      mappedNativeIds.has(row.primitiveId) && (row.type !== 'Polyline' || row.layerId === 11);
    if (hasDetailedMapping || primitiveIds.has(row.primitiveId)) continue;
    primitiveIds.add(row.primitiveId);
    const primitiveEvidence = evidence(documentType, documentInfo.uuid,
      apiFieldPath('primitiveInventory', index, 'primitiveId'));
    const layerEvidence = evidence(documentType, documentInfo.uuid,
      apiFieldPath('primitiveInventory', index, 'layerId'));
    const layerId = String(row.layerId);
    mappedBoardPrimitives.push({
      primitive_id: row.primitiveId,
      kind: 'other',
      geometry: factUnknown('native_' + row.type.toLowerCase() + '_geometry_not_mapped', primitiveEvidence),
      layer_ids: layerIds.has(layerId) ? factObserved([layerId], layerEvidence)
        : factUnknown('primitive_layer_not_resolved_to_observed_board_layer', layerEvidence),
      net_id: factUnknown('native_' + row.type.toLowerCase() + '_net_not_captured', primitiveEvidence),
      locked: factUnknown('native_primitive_lock_not_captured', primitiveEvidence),
      native_kind: row.type,
      evidence_refs: [primitiveEvidence],
    });
  }
  const expectedBoardPrimitiveCount = inventoryRows.filter(row =>
    !['Component', 'Pad', 'ComponentPad'].includes(row?.type)).length;
  const primitiveInventoryComplete = inventoryRowsComplete && inventoryIds.size === inventoryRows.length &&
    inventorySpecializedTypesMatch && componentInventoryMatches && padInventoryMatches &&
    mappedBoardPrimitives.length === expectedBoardPrimitiveCount;
  const primitiveCoverage = !isPcb
    ? unknownCoverage('board_primitives_not_read_without_pcb_focus')
    : primitiveInventoryComplete
      ? exactCoverage(mappedBoardPrimitives.length)
      : inventoryStatistic?.status === 'observed'
        ? partialCoverage(expectedBoardPrimitiveCount, mappedBoardPrimitives.length,
          'primitive_inventory_or_identity_reconciliation_incomplete')
        : inventoryStatistic?.status === 'unknown' &&
          inventoryStatistic.reason === 'api_missing:pcb_Primitive.findPrimitives'
          ? partialCoverage(null, mappedBoardPrimitives.length, 'primitive_inventory_api_unavailable')
          : inventoryStatistic?.status === 'unknown' &&
            typeof inventoryStatistic.reason === 'string' &&
            inventoryStatistic.reason.startsWith('primitive_inventory_')
            ? partialCoverage(null, mappedBoardPrimitives.length, 'primitive_inventory_unreadable')
        : partialCoverage(null, mappedBoardPrimitives.length,
          'some_supported_primitive_inventory_or_identity_is_incomplete');

  const nativeConstraintRows = constraintRegionRows(snapshot);
  const regionStatistic = snapshot.statistics?.constraintRegions;
  const uniqueRegionRows = [];
  const regionIdCounts = new Map();
  for (const row of nativeConstraintRows) {
    const id = usableNativeId(row.primitiveId);
    if (id) regionIdCounts.set(id, (regionIdCounts.get(id) || 0) + 1);
  }
  for (const [index, row] of nativeConstraintRows.entries()) {
    const nativeId = usableNativeId(row.primitiveId);
    if (!nativeId || regionIdCounts.get(nativeId) !== 1) continue;
    const regionEvidence = evidence(documentType, documentInfo.uuid,
      apiFieldPath('constraintRegions', index, 'primitiveId'));
    const rawField = field => capturedFact(row[field], evidence(documentType, documentInfo.uuid,
      apiFieldPath('constraintRegions', index, field)));
    uniqueRegionRows.push({
      constraint_id: `region:${nativeId}`,
      kind: factObserved('opaque', regionEvidence),
      value: factObserved({
        rule_type: rawField('ruleType'),
        layer: rawField('layer'),
        region_name: rawField('regionName'),
        line_width: rawField('lineWidth'),
        primitive_lock: rawField('primitiveLock'),
        polygon_source: rawField('polygonSource'),
      }, regionEvidence),
      applicability: factUnknown('region_rule_applicability_not_verified'),
      evidence_refs: [regionEvidence],
    });
  }
  const allRegionIdsUnique = uniqueRegionRows.length === nativeConstraintRows.length;
  const regionCount = regionStatistic?.status === 'observed' ? regionStatistic.value?.count : null;
  const constraintsCoverage = !isPcb
    ? unknownCoverage('constraint_regions_not_read_without_pcb_focus')
    : !Number.isInteger(regionCount) || regionCount < 0
      ? uniqueRegionRows.length
        ? partialCoverage(null, uniqueRegionRows.length, 'constraint_region_inventory_count_unknown')
        : unknownCoverage(regionStatistic?.reason || 'constraint_region_inventory_not_read')
      : Array.isArray(snapshot.details?.constraintRegions) && regionCount === nativeConstraintRows.length && allRegionIdsUnique
        ? exactCoverage(uniqueRegionRows.length)
        : partialCoverage(regionCount, uniqueRegionRows.length,
          allRegionIdsUnique ? 'constraint_region_rows_incomplete' : 'constraint_region_identity_incomplete');

  const capturedRoutingRuleFacts = snapshot.statistics?.routingRuleFacts;
  const numericRoutingConstraints = [];
  const perNetRoutingConstraints = [];
  const expectedNetCount = snapshot.statistics.nets?.status === 'observed' &&
    Number.isSafeInteger(snapshot.statistics.nets.value?.count)
    ? snapshot.statistics.nets.value.count : null;
  const boardNetNames = nets.filter(net => net.name?.status === 'observed' && typeof net.name.value === 'string');
  const boardNetNamesUnique = new Set(boardNetNames.map(net => net.name.value)).size === boardNetNames.length;
  const perNetFacts = capturedRoutingRuleFacts?.value?.per_net;
  const perNetFactNames = perNetFacts && typeof perNetFacts === 'object' && !Array.isArray(perNetFacts)
    ? Object.keys(perNetFacts) : [];
  const perNetFactsMatchBoard = Number.isInteger(expectedNetCount) && boardNetNamesUnique &&
    boardNetNames.length === expectedNetCount && perNetFactNames.length === expectedNetCount &&
    boardNetNames.every(net => Object.hasOwn(perNetFacts, net.name.value));
  const numericRuleParameters = [
    ['trace_width_mm', 'width'], ['clearance_mm', 'clearance'],
    ['via_diameter_mm', 'via'], ['via_clearance_mm', 'via'],
  ];
  if (capturedRoutingRuleFacts?.status === 'observed' &&
      capturedRoutingRuleFacts.value && typeof capturedRoutingRuleFacts.value === 'object') {
    for (const [parameter, kind] of numericRuleParameters) {
      const fact = capturedRoutingRuleFacts.value[parameter];
      if (fact?.status !== 'observed' || typeof fact.value?.value !== 'string' ||
          fact.value.unit !== 'mm') continue;
      const ruleEvidence = evidence(documentType, documentInfo.uuid,
        '/statistics/routingRuleFacts/' + parameter);
      numericRoutingConstraints.push({
        constraint_id: 'captured:' + parameter,
        kind: factObserved(kind, ruleEvidence),
        value: factObserved({ parameter, value: fact.value.value, unit: 'mm' }, ruleEvidence),
        applicability: factObserved('all_nets', ruleEvidence),
        evidence_refs: [ruleEvidence],
      });
    }
    const edgeFact = capturedRoutingRuleFacts.value.edge_clearance_mm;
    const ruleEvidence = evidence(documentType, documentInfo.uuid,
      '/statistics/routingRuleFacts/edge_clearance_mm');
    const edgeClearanceObserved = edgeFact?.status === 'observed' &&
      typeof edgeFact.value?.value === 'string' && edgeFact.value.unit === 'mm';
    numericRoutingConstraints.push({
      constraint_id: 'captured:edge_clearance_mm',
      kind: factObserved('mechanical', ruleEvidence),
      value: edgeClearanceObserved
        ? factObserved({ parameter: 'edge_clearance_mm', value: edgeFact.value.value, unit: 'mm' }, ruleEvidence)
        : factUnknown(edgeFact?.reason || 'routing_rule_edge_clearance_not_observed', ruleEvidence),
      applicability: factObserved('board', ruleEvidence),
      evidence_refs: [ruleEvidence],
    });
    const viaDrillFact = capturedRoutingRuleFacts.value.via_drill_mm;
    if (viaDrillFact?.status === 'observed' && typeof viaDrillFact.value?.value === 'string' &&
        viaDrillFact.value.unit === 'mm') {
      const ruleEvidence = evidence(documentType, documentInfo.uuid,
        '/statistics/routingRuleFacts/via_drill_mm');
      numericRoutingConstraints.push({
        constraint_id: 'captured:via_drill_mm',
        kind: factObserved('via', ruleEvidence),
        value: factObserved({ parameter: 'via_drill_mm', value: viaDrillFact.value.value, unit: 'mm' }, ruleEvidence),
        applicability: factObserved('all_nets', ruleEvidence),
        evidence_refs: [ruleEvidence],
      });
    }
    if (perNetFacts && typeof perNetFacts === 'object' && !Array.isArray(perNetFacts)) {
      for (const [parameter, kind] of [
        ['trace_width_mm', 'width'], ['clearance_mm', 'clearance'],
        ['via_diameter_mm', 'via'], ['via_clearance_mm', 'via'], ['via_drill_mm', 'via'],
      ]) {
        if (capturedRoutingRuleFacts.value[parameter]?.status === 'observed') continue;
        for (const [index, net] of boardNetNames.entries()) {
          const fact = perNetFacts[net.name.value]?.[parameter];
          if (fact?.status !== 'observed' || typeof fact.value?.value !== 'string' || fact.value.unit !== 'mm') continue;
          const ruleEvidence = evidence(documentType, documentInfo.uuid,
            '/statistics/routingRuleFacts/per_net/' + index + '/' + parameter);
          const netApplicability = {
            status: 'observed', value: net.net_id, evidence_refs: [ruleEvidence, ...net.name.evidence_refs],
            limitation_codes: [],
          };
          perNetRoutingConstraints.push({
            constraint_id: 'captured:' + net.net_id + ':' + parameter,
            kind: factObserved(kind, ruleEvidence),
            value: factObserved({ parameter, value: fact.value.value, unit: 'mm' }, ruleEvidence),
            applicability: netApplicability,
            evidence_refs: [ruleEvidence, ...net.name.evidence_refs],
          });
        }
      }
    }
  }
  if (isPcb && !numericRoutingConstraints.some(row => row.constraint_id === 'captured:edge_clearance_mm')) {
    const ruleEvidence = evidence(documentType, documentInfo.uuid,
      '/statistics/routingRuleFacts/edge_clearance_mm');
    numericRoutingConstraints.push({
      constraint_id: 'captured:edge_clearance_mm',
      kind: factObserved('mechanical', ruleEvidence),
      value: factUnknown(capturedRoutingRuleFacts?.reason || 'routing_rule_edge_clearance_not_observed', ruleEvidence),
      applicability: factObserved('board', ruleEvidence),
      evidence_refs: [ruleEvidence],
    });
  }
  const allConstraintRows = [...uniqueRegionRows, ...numericRoutingConstraints, ...perNetRoutingConstraints];
  const perNetRuleComplete = parameter => Number.isInteger(expectedNetCount) && expectedNetCount > 0 &&
    perNetFactsMatchBoard &&
    perNetRoutingConstraints.filter(row => row.constraint_id.endsWith(':' + parameter)).length === expectedNetCount;
  const perNetTraceWidthsComplete = perNetRuleComplete('trace_width_mm');
  const perNetClearancesComplete = perNetRuleComplete('clearance_mm');
  const perNetViaDiametersComplete = perNetRuleComplete('via_diameter_mm');
  const perNetViaClearancesComplete = perNetRuleComplete('via_clearance_mm');
  const perNetViaDrillsComplete = perNetRuleComplete('via_drill_mm');
  const globalViaDiameterComplete = numericRoutingConstraints.some(row =>
    row.constraint_id === 'captured:via_diameter_mm');
  const globalViaClearanceComplete = numericRoutingConstraints.some(row =>
    row.constraint_id === 'captured:via_clearance_mm');
  const traceWidthsComplete = capturedRoutingRuleFacts?.value?.trace_width_mm?.status === 'observed' ||
    perNetTraceWidthsComplete;
  const clearancesComplete = capturedRoutingRuleFacts?.value?.clearance_mm?.status === 'observed' ||
    perNetClearancesComplete;
  const viaDiametersComplete = globalViaDiameterComplete || perNetViaDiametersComplete;
  const viaClearancesComplete = globalViaClearanceComplete || perNetViaClearancesComplete;
  const capturedNumericRulesComplete = traceWidthsComplete && clearancesComplete &&
    viaDiametersComplete && viaClearancesComplete;
  const expectedRuleCount = parameter => capturedRoutingRuleFacts?.value?.[parameter]?.status === 'observed' ||
    !perNetFacts || !Number.isInteger(expectedNetCount) ? 1 : expectedNetCount;
  const expectedNumericRuleCount = ['trace_width_mm', 'clearance_mm', 'via_diameter_mm', 'via_clearance_mm']
    .reduce((count, parameter) => count + expectedRuleCount(parameter), 0);
  const globalViaDrillObserved = capturedRoutingRuleFacts?.value?.via_drill_mm?.status === 'observed';
  const perNetViaDrillObserved = perNetRoutingConstraints.some(row =>
    row.constraint_id.endsWith(':via_drill_mm'));
  const expectedViaDrillRuleCount = globalViaDrillObserved || !Number.isInteger(expectedNetCount)
    ? 1 : expectedNetCount;
  const optionalCapturedRuleCount = numericRoutingConstraints.filter(row =>
    row.constraint_id === 'captured:edge_clearance_mm').length +
    (globalViaDrillObserved ? 1 : perNetViaDrillObserved ? expectedViaDrillRuleCount : 0);
  const viaDrillFactsPartial = !globalViaDrillObserved && perNetViaDrillObserved &&
    !perNetViaDrillsComplete;
  const allConstraintsCoverage = !isPcb
    ? constraintsCoverage
    : capturedRoutingRuleFacts?.status === 'observed'
      ? capturedNumericRulesComplete && !viaDrillFactsPartial && constraintsCoverage.status === 'complete'
        ? exactCoverage(allConstraintRows.length)
        : partialCoverage(Number.isInteger(regionCount) && regionCount >= 0
          ? regionCount + expectedNumericRuleCount + optionalCapturedRuleCount : null, allConstraintRows.length,
        viaDrillFactsPartial ? 'net_via_drill_coverage_incomplete'
          : capturedNumericRulesComplete ? 'constraint_region_rows_incomplete' : 'global_routing_rule_facts_incomplete')
      : constraintsCoverage.status === 'complete'
        ? exactCoverage(allConstraintRows.length)
        : partialCoverage(Number.isInteger(constraintsCoverage.expected)
          ? constraintsCoverage.expected + 1 : null, allConstraintRows.length,
        constraintsCoverage.omitted_reason || 'routing_rule_facts_not_observed');

  const capturedStackup = snapshot.details?.stackup?.status === 'observed'
    ? snapshot.details.stackup.value : null;
  const physicalLayers = stackupRows(snapshot);
  const stackupCrosswalk = isPcb && physicalLayers ? buildStackupLayerCrosswalk(snapshot) : null;
  const stackupIdsComplete = Array.isArray(physicalLayers) && physicalLayers.every(row => {
    const value = row?.layerId?.value;
    return row?.layerId?.status === 'observed' &&
      ((typeof value === 'string' && value.length > 0) ||
        (typeof value === 'number' && Number.isSafeInteger(value)));
  });
  const layerIdCrosswalkAvailable = layerInventoryComplete && stackupIdsComplete;
  const physicalStackupCoverage = physicalLayers
    ? exactCoverage(physicalLayers.length)
    : unknownCoverage(snapshot.details?.stackup?.reason || 'physical_stackup_not_read');
  const physicalStackup = physicalLayers ? factObserved({
    raw_unit: rawStringFact(capturedStackup.unit,
      evidence(documentType, documentInfo.uuid, '/details/stackup/value/unit'), 'stackup_unit_not_observed'),
    raw_total_thickness: rawValueFact(capturedStackup.totalThickness,
      evidence(documentType, documentInfo.uuid, '/details/stackup/value/totalThickness'),
      'stackup_total_thickness_not_observed'),
    raw_total_thickness_type: rawTypeFact(capturedStackup.totalThickness,
      evidence(documentType, documentInfo.uuid, '/details/stackup/value/totalThickness'),
      'stackup_total_thickness_not_observed'),
    total_thickness: physicalLengthFact(capturedStackup.totalThickness, capturedStackup.unit,
      evidence(documentType, documentInfo.uuid, '/details/stackup/value/totalThickness')),
    layers: physicalLayers.map((row, index) => {
      const field = (name, value = row[name]) => evidence(documentType, documentInfo.uuid,
        apiFieldPath('stackup/value/layers', index, name));
      const thicknessEvidence = field('thickness');
      const permittivityEvidence = field('permittivity');
      const lossTangentEvidence = field('lossTangent');
      const idEvidence = field('layerId');
      const crosswalkRow = stackupCrosswalk?.rows?.[index];
      let matchStatus = layerIdCrosswalkAvailable ? crosswalkRow?.match_status || 'unknown' : 'unknown';
      let matchReason = !layerInventoryComplete ? 'editor_layer_inventory_or_identity_incomplete'
        : !stackupIdsComplete ? 'physical_stackup_layer_ids_incomplete'
          : crosswalkRow?.reason || 'layer_id_correspondence_not_observed';
      let editorLayerIdCandidate = factUnknown(matchReason, idEvidence);
      if (matchStatus === 'candidate') {
        const editorIdFact = crosswalkRow?.editor_layer?.id;
        const editorId = editorIdFact?.status === 'observed' &&
          ((typeof editorIdFact.value === 'string' && editorIdFact.value.length > 0) ||
            (typeof editorIdFact.value === 'number' && Number.isSafeInteger(editorIdFact.value)))
          ? editorIdFact.value : null;
        const editorLayerIndex = editorId === null ? -1 : layerRows(snapshot).findIndex(layer =>
          layer?.id?.status === 'observed' && layer.id.value === editorId);
        if (editorLayerIndex >= 0) {
          const editorIdEvidence = evidence(documentType, documentInfo.uuid,
            apiFieldPath('layers', editorLayerIndex, 'id'));
          editorLayerIdCandidate = factCandidate(editorId, [idEvidence, editorIdEvidence]);
        } else {
          matchStatus = 'unknown';
          matchReason = 'editor_layer_id_candidate_unavailable';
          editorLayerIdCandidate = factUnknown(matchReason, idEvidence);
        }
      }
      return {
        array_index: index,
        native_layer_id: rawNativeIdFact(row.layerId, idEvidence),
        layer_name: rawStringFact(row.layerName, field('layerName'), 'stackup_layer_name_not_observed'),
        layer_type: rawStringFact(row.layerType, field('layerType'), 'stackup_layer_type_not_observed'),
        kind: rawStringFact(row.kind, field('kind'), 'stackup_layer_kind_not_observed'),
        material: rawStringFact(row.material, field('material'), 'stackup_layer_material_not_observed'),
        raw_thickness: rawValueFact(row.thickness, thicknessEvidence, 'stackup_layer_thickness_not_observed'),
        raw_thickness_type: rawTypeFact(row.thickness, thicknessEvidence, 'stackup_layer_thickness_not_observed'),
        thickness: physicalLengthFact(row.thickness, capturedStackup.unit, thicknessEvidence),
        permittivity: rawDecimalFact(row.permittivity, permittivityEvidence),
        raw_permittivity_type: rawTypeFact(row.permittivity, permittivityEvidence,
          'stackup_permittivity_not_observed'),
        loss_tangent: rawDecimalFact(row.lossTangent, lossTangentEvidence),
        raw_loss_tangent_type: rawTypeFact(row.lossTangent, lossTangentEvidence,
          'stackup_loss_tangent_not_observed'),
        is_keep_island: observedBoolean(row.isKeepIsland, field('isKeepIsland')),
        z_index: row.zIndex?.status === 'observed' && Number.isSafeInteger(row.zIndex.value)
          ? factObserved(row.zIndex.value, field('zIndex'))
          : factUnknown(row.zIndex?.reason || 'stackup_z_index_not_observed', field('zIndex')),
        editor_layer_match_status: matchStatus,
        editor_layer_id_candidate: editorLayerIdCandidate,
        evidence_refs: [evidence(documentType, documentInfo.uuid,
          `/details/stackup/value/layers/${index}`)],
      };
    }),
    evidence_refs: [evidence(documentType, documentInfo.uuid, '/details/stackup/value/layers')],
  }, evidence(documentType, documentInfo.uuid, '/details/stackup')) : null;

  const mappedFootprintDefinitions = [...footprintDefinitions.values()].map(captured =>
    footprintDefinition(captured, Math.max(0, captured.footprintIndex), documentType, documentInfo, evidence));
  const boardFrames = [
    ...(isPcb ? [{
      frame_id: nativeBoardFrameId,
      kind: 'board',
      unit: 'mil',
      handedness: factUnknown('native_board_frame_handedness_and_origin_not_runtime_verified', boardEvidence),
      parent_id: null,
      to_parent: null,
      evidence_refs: [boardEvidence],
    }] : []),
    ...mappedFootprintDefinitions.flatMap(footprint => footprint.frame ? [footprint.frame] : []),
  ];
  const differentialPairRows = Array.isArray(snapshot.details?.differentialPairs)
    ? snapshot.details.differentialPairs : [];
  const differentialPairs = [];
  const netByName = new Map();
  const duplicateNetNamesForPairs = new Set();
  for (const net of nets) {
    const name = net.name?.status === 'observed' && typeof net.name.value === 'string' ? net.name.value : null;
    if (!name || netByName.has(name)) {
      if (name) duplicateNetNamesForPairs.add(name);
      continue;
    }
    netByName.set(name, net);
  }
  let differentialPairMappingComplete = snapshot.statistics?.differentialPairs?.status === 'observed' &&
    Number.isSafeInteger(snapshot.statistics.differentialPairs.value?.count) &&
    snapshot.statistics.differentialPairs.value.count === differentialPairRows.length;
  const differentialPairNames = new Set();
  const differentialPairNetKeys = new Set();
  for (const [index, row] of differentialPairRows.entries()) {
    const field = key => evidence(documentType, documentInfo.uuid, "/details/differentialPairs/" + index + "/" + key);
    const validString = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
    const name = validString(row?.name) ? row.name : null;
    const positiveName = validString(row?.positiveNet) ? row.positiveNet : null;
    const negativeName = validString(row?.negativeNet) ? row.negativeNet : null;
    const positive = positiveName && !duplicateNetNamesForPairs.has(positiveName) ? netByName.get(positiveName) : null;
    const negative = negativeName && !duplicateNetNamesForPairs.has(negativeName) ? netByName.get(negativeName) : null;
    const pairKey = positive && negative ? [positive.net_id, negative.net_id].sort().join('|') : null;
    if (!name || !positive || !negative || positive === negative || differentialPairNames.has(name) ||
      !pairKey || differentialPairNetKeys.has(pairKey)) differentialPairMappingComplete = false;
    if (name) differentialPairNames.add(name);
    if (pairKey) differentialPairNetKeys.add(pairKey);
    differentialPairs.push({
      pair_id: 'differential-pair:' + index,
      name: name ? factObserved(name, field('name')) : factUnknown('differential_pair_name_invalid', field('name')),
      positive_net_id: positive ? factObserved({ net_id: positive.net_id }, field('positiveNet')) : factUnknown('differential_pair_positive_net_unmapped', field('positiveNet')),
      negative_net_id: negative ? factObserved({ net_id: negative.net_id }, field('negativeNet')) : factUnknown('differential_pair_negative_net_unmapped', field('negativeNet')),
      evidence_refs: [field('name'), field('positiveNet'), field('negativeNet')],
    });
  }
  const differentialPairCoverage = differentialPairMappingComplete
    ? { status: 'complete', expected: differentialPairs.length, observed: differentialPairs.length }
    : { status: 'partial', expected: snapshot.statistics?.differentialPairs?.value?.count ?? null,
      observed: differentialPairs.length, omitted_reason: 'differential_pair_net_or_identity_mapping_incomplete' };

  const netRuleStatistic = snapshot.statistics?.netRules;
  const netRuleRows = snapshot.details?.netRules;
  const netRuleConfigurationSource = netRuleStatistic?.status === 'observed'
    ? netRuleStatistic.value?.configurationName : null;
  const netRuleConfigurationEvidence = evidence(documentType, documentInfo.uuid,
    '/statistics/netRules/configurationName');
  const netRuleConfigurationFact = netRuleConfigurationSource?.status === 'observed' &&
    typeof netRuleConfigurationSource.value === 'string' && netRuleConfigurationSource.value.length > 0
    ? factObserved(netRuleConfigurationSource.value, netRuleConfigurationEvidence)
    : factUnknown(netRuleConfigurationSource?.reason || 'net_rule_configuration_name_not_observed',
      netRuleConfigurationEvidence);
  const netRuleNameCounts = new Map();
  for (const net of nets) {
    const name = net.name?.status === 'observed' ? net.name.value : null;
    if (typeof name === 'string') netRuleNameCounts.set(name, (netRuleNameCounts.get(name) || 0) + 1);
  }
  const netRuleIdentity = (name, ruleNameEvidence) => {
    if (netRuleNameCounts.get(name) !== 1) return factUnknown('net_rule_name_not_uniquely_mapped', ruleNameEvidence);
    const net = nets.find(row => row.name?.status === 'observed' && row.name.value === name);
    const netIndex = netRows(snapshot).findIndex(row =>
      row?.name?.status === 'observed' && row.name.value === name);
    if (netIndex < 0) return factUnknown('net_rule_name_not_uniquely_mapped', ruleNameEvidence);
    const netEvidence = evidence(documentType, documentInfo.uuid, apiFieldPath('nets', netIndex, 'name'));
    return factDerived(net.identity, [ruleNameEvidence, netEvidence],
      ['net_rule_name_exactly_matched_to_unique_captured_net']);
  };
  const netRuleFields = (rawFields, rootIndex, subIndex = null) => Object.fromEntries(
    Object.entries(NET_RULE_FIELD_SOURCES).map(([fieldId, sourceName]) => {
      const source = rawFields?.[fieldId];
      const fieldPath = subIndex === null
        ? apiFieldPath('netRules', rootIndex, sourceName)
        : `/details/netRules/${rootIndex}/sub/${subIndex}/${sourceName}`;
      const sourceEvidence = evidence(documentType, documentInfo.uuid, fieldPath);
      if (!source || source.status === 'unknown') {
        return [fieldId, factUnknown(source?.reason || 'net_rule_field_not_returned', sourceEvidence)];
      }
      if (source.status === 'unsupported') {
        return [fieldId, factUnsupported(source.reason || 'net_rule_field_value_unsupported', sourceEvidence)];
      }
      if (source.status !== 'observed' || !source.value ||
        !['configured', 'default', 'unset'].includes(source.value.kind) ||
        source.value.kind === 'configured' &&
          (typeof source.value.name !== 'string' || !source.value.name || source.value.name.length > 256) ||
        source.value.kind !== 'configured' && source.value.name !== null) {
        return [fieldId, factUnsupported('net_rule_field_value_unsupported', sourceEvidence)];
      }
      return [fieldId, factObserved({ kind: source.value.kind, name: source.value.name }, sourceEvidence)];
    }),
  );
  let netRuleCapture = factUnknown(
    netRuleStatistic?.status === 'unknown' ? netRuleStatistic.reason || 'net_rule_inventory_not_observed'
      : 'net_rule_inventory_not_observed',
    evidence(documentType, documentInfo.uuid, apiFieldPath('netRules')));
  let netRuleCoverage = unknownCoverage('net_rule_inventory_not_observed');
  if (netRuleStatistic?.status === 'unsupported') {
    netRuleCapture = factUnsupported(netRuleStatistic.reason || 'net_rule_payload_unsupported',
      evidence(documentType, documentInfo.uuid, apiFieldPath('netRules')));
    netRuleCoverage = { status: 'unsupported', expected: null, observed: null,
      omitted_reason: netRuleStatistic.reason || 'net_rule_payload_unsupported' };
  } else if (netRuleStatistic?.status === 'observed' && Array.isArray(netRuleRows) &&
    Number.isSafeInteger(netRuleStatistic.value?.count) && netRuleStatistic.value.count === netRuleRows.length) {
    try {
      const ruleRecords = [];
      const allUnrecognizedFieldNames = new Set();
      let partial = netRuleStatistic.value.coverage === 'partial';
      for (const row of netRuleRows) {
        if (!row || !Number.isSafeInteger(row.sourceIndex) || row.sourceIndex < 0 ||
          !['net', 'netClass'].includes(row.type) || typeof row.name !== 'string' || !row.name ||
          !Array.isArray(row.sub) || row.sub.some(entry => !entry || !Number.isSafeInteger(entry.sourceIndex) ||
            entry.sourceIndex < 0 || typeof entry.name !== 'string' || !entry.name)) {
          throw new Error('net_rule_snapshot_invalid');
        }
        const rootNamePath = apiFieldPath('netRules', row.sourceIndex, 'name');
        const rootNameEvidence = evidence(documentType, documentInfo.uuid, rootNamePath);
        for (const fieldName of row.unrecognizedFieldNames || []) {
          if (typeof fieldName !== 'string' || !fieldName || fieldName.length > 128) {
            throw new Error('net_rule_snapshot_invalid');
          }
          allUnrecognizedFieldNames.add(fieldName);
          partial = true;
        }
        if ((row.unsupportedFieldCount || 0) > 0) partial = true;
        const fields = netRuleFields(row.fields, row.sourceIndex);
        partial ||= Object.values(fields).some(field => field.status !== 'observed');
        if (row.type === 'netClass') {
          const sub = row.sub.map(entry => {
            const subPath = `/details/netRules/${row.sourceIndex}/sub/${entry.sourceIndex}`;
            const nameEvidence = evidence(documentType, documentInfo.uuid, `${subPath}/name`);
            for (const fieldName of entry.unrecognizedFieldNames || []) {
              if (typeof fieldName !== 'string' || !fieldName || fieldName.length > 128) {
                throw new Error('net_rule_snapshot_invalid');
              }
              allUnrecognizedFieldNames.add(fieldName);
              partial = true;
            }
            if ((entry.unsupportedFieldCount || 0) > 0) partial = true;
            const entryFields = netRuleFields(entry.fields, row.sourceIndex, entry.sourceIndex);
            partial ||= Object.values(entryFields).some(field => field.status !== 'observed');
            const identity = netRuleIdentity(entry.name, nameEvidence);
            partial ||= identity.status !== 'derived';
            return { source_index: entry.sourceIndex, name: factObserved(entry.name, nameEvidence),
              fields: entryFields, net_identity: identity };
          });
          ruleRecords.push({ source_index: row.sourceIndex, scope: 'net_class',
            name: factObserved(row.name, rootNameEvidence), fields, sub });
        } else {
          const identity = netRuleIdentity(row.name, rootNameEvidence);
          partial ||= identity.status !== 'derived';
          ruleRecords.push({ source_index: row.sourceIndex, scope: 'net',
            name: factObserved(row.name, rootNameEvidence), fields, net_identity: identity });
        }
      }
      const status = partial ? 'partial' : 'complete';
      netRuleCoverage = collectionCoverage(status, netRuleRows.length, netRuleRows.length,
        partial ? 'rule_field_mapping_or_coverage_incomplete' : null);
      netRuleCapture = factDerived({ records: ruleRecords, coverage: netRuleCoverage,
        unrecognized_field_names: [...allUnrecognizedFieldNames].sort(),
        configuration_name: netRuleConfigurationFact },
      [evidence(documentType, documentInfo.uuid, apiFieldPath('netRules'))],
      ['named_net_rule_references_only_not_numeric_constraints_or_priority']);
    } catch {
      netRuleCapture = factUnsupported('net_rule_snapshot_invalid',
        evidence(documentType, documentInfo.uuid, apiFieldPath('netRules')));
      netRuleCoverage = { status: 'unsupported', expected: null, observed: null,
        omitted_reason: 'net_rule_snapshot_invalid' };
    }
  }

  const board = {
    board_id: boardId,
    identity: nativeIdentity('board_relationship', boardNativeId),
    pcb_document: factObserved(nativeIdentity('pcb', pcbNativeId), boardEvidence),
    schematic_document_ids: [schematicDocumentId],
    frames: boardFrames,
    components: mappedBoardComponents,
    nets,
    layers: mappedLayers,
    stackup: [],
    primitives: mappedBoardPrimitives,
    bindings: [],
    ...(isPcb ? { unassigned_pads: unassignedPads } : {}),
    no_connects: schematicNoConnects,
    constraints: allConstraintRows,
    differential_pairs: differentialPairs,
    net_rule_capture: netRuleCapture,
    coverage: {
      frames: boardFrames.length
        ? partialCoverage(null, boardFrames.length,
          isPcb ? 'native_board_frame_origin_and_footprint_transform_unverified'
            : 'only_referenced_footprint_local_frames_are_retained')
        : unknownCoverage('coordinate_frames_not_read'),
      components: boardComponentsCoverage,
      nets: boardNetCoverage,
      layers: layerCoverage,
      stackup: unknownCoverage('physical_stackup_not_read'),
      physical_stackup: physicalStackupCoverage,
      primitives: primitiveCoverage,
      bindings: unknownCoverage('logical_pin_to_physical_pad_binding_not_provided_by_current_capture'),
      no_connects: noConnectCoverage,
      constraints: allConstraintsCoverage,
      pads: boardPadCoverage,
      differential_pairs: differentialPairCoverage,
      net_rules: netRuleCoverage,
    },
    evidence_refs: [boardEvidence],
    ...(physicalStackup ? { physical_stackup: physicalStackup } : {}),
  };

  const project = {
    project_id: `project:${projectId}`,
    identity: nativeIdentity('project', projectId),
    title: observedString({ status: 'observed', value: projectInfo.friendlyName },
      evidence(documentType, documentInfo.uuid, '/project/value/friendlyName')),
    boards: [board],
    schematics: [schematicDocument],
    symbols: [],
    devices: [...deviceDefinitions.entries()].map(([key, captured]) => {
      const footprintRows = [...(observedFootprintsByDevice.get(key)?.entries() || [])];
      const associatedFootprints = footprintRows.map(([, row]) => row.identity);
      const relationEvidence = footprintRows.flatMap(([, row]) => row.evidenceRefs);
      return {
        device_id: `device:${captured.identity.native_id}`,
        identity: captured.identity,
        symbol: factUnknown('device_symbol_definition_not_read'),
        footprints: associatedFootprints.length
          ? { status: 'observed', value: associatedFootprints, evidence_refs: relationEvidence, limitation_codes: [] }
          : factUnknown('device_footprint_association_not_observed'),
        attributes: factUnknown('device_library_attributes_not_read'),
        coverage: {
          footprints: associatedFootprints.length
            ? partialCoverage(null, associatedFootprints.length,
              'only_footprints_observed_on_captured_component_instances_are_listed')
            : unknownCoverage('device_footprint_library_inventory_not_read'),
        },
        evidence_refs: captured.evidenceRefs,
      };
    }),
    footprints: mappedFootprintDefinitions.map(({ frame: _frame, ...footprint }) => footprint),
    ...(boardRelationRows !== null ? { board_relations: boardRelationRows } : {}),
    coverage: {
      boards: partialCoverage(null, 1, 'only_board_associated_with_current_focus_is_retained'),
      board_relations: boardRelationCoverage,
      schematics: partialCoverage(null, 1, isSchematic
        ? 'only_current_schematic_page_is_read' : 'schematic_pages_not_read_without_switching_focus'),
      symbols: unknownCoverage('symbol_library_not_read'),
      devices: deviceDefinitions.size
        ? partialCoverage(null, deviceDefinitions.size, 'only_devices_referenced_by_captured_component_instances_are_retained')
        : unknownCoverage('device_library_inventory_not_read'),
      footprints: footprintDefinitions.size
        ? partialCoverage(null, footprintDefinitions.size, 'only_footprints_referenced_by_captured_component_instances_are_retained')
        : unknownCoverage('footprint_library_inventory_not_read'),
    },
    evidence_refs: [projectEvidence],
  };

  return {
    schema_id: 'pcb-agent-project-ir/1',
    schema_version: '1',
    adapter: { adapter_id: ADAPTER, editor_version: UNKNOWN_EDITOR_VERSION, api_version: null, sdk_version: null },
    payload_sha256: await sha256Hex(canonicalJson(project)),
    project,
  };
}
