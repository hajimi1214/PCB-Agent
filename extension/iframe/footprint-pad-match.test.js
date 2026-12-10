import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFootprintPadMatches } from './footprint-pad-match.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function component(overrides = {}) {
  return {
    primitiveId: observed('component-1'),
    footprintUuid: observed('footprint-1'),
    footprintLibraryUuid: observed('library-1'),
    ...overrides,
  };
}

function instancePad(id, number, owner = 'component-1', metallization = observed(true), hole = observed(null), shape = unknown('shape_unavailable')) {
  return {
    primitiveId: observed(id),
    componentPrimitiveId: owner === null ? unknown('owner_unknown') : observed(owner),
    number: typeof number === 'string' ? observed(number) : number,
    metallization,
    hole,
    shape,
  };
}

function libraryPad(id, number, plated = observed(true), holeType = observed(null), holeDiameter = unknown('not_applicable'), slotSize = unknown('not_applicable'),
  shape = unknown('shape_unavailable'), width = unknown('width_unavailable'), height = unknown('height_unavailable')) {
  return {
    padId: observed(id), padNumber: typeof number === 'string' ? observed(number) : number,
    plated, holeType, holeDiameter, slotSize, shape, width, height,
  };
}

function footprint(pads, overrides = {}) {
  return {
    uuid: observed('footprint-1'), libraryUuid: observed('library-1'),
    geometry: observed({ pads: observed(pads) }), ...overrides,
  };
}

test('reports unique exact-number matches only within the owning component', () => {
  const result = buildFootprintPadMatches(component(), [
    instancePad('instance-1', '1'), instancePad('other-component', '1', 'component-2'),
  ], footprint([libraryPad('library-pad-1', '1')]));
  assert.deepEqual(result.summary, { unique: 1, missing: 0, ambiguous: 0, unknown: 0 });
  assert.deepEqual(result.rows[0], {
    padNumber: '1', status: 'unique', reason: null,
    instancePadIds: ['instance-1'], libraryPadIds: ['library-pad-1'],
    metallizationComparison: { status: 'match', instanceValue: true, libraryValue: true, reason: null },
    holeComparison: {
      typeStatus: 'match', dimensionsStatus: 'not_applicable', instanceType: null, libraryType: null,
      instanceDimensions: null, libraryDimensions: null, reason: null,
    },
    shapeComparison: {
      typeStatus: 'unknown', dimensionsStatus: 'unknown', instanceType: null, libraryType: null,
      instanceDimensions: null, libraryDimensions: null, reason: 'shape_unavailable',
    },
  });
});

test('compares ellipse and square-corner rectangle dimensions for unique number matches', () => {
  const ellipse = buildFootprintPadMatches(component(), [
    instancePad('instance-ellipse', '1', 'component-1', observed(true), observed(null), observed(['ELLIPSE', 10, 20])),
  ], footprint([libraryPad('library-ellipse', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('ELLIPSE'), observed(10), observed(20))]));
  assert.deepEqual(ellipse.rows[0].shapeComparison, {
    typeStatus: 'match', dimensionsStatus: 'match', instanceType: 'ELLIPSE', libraryType: 'ELLIPSE',
    instanceDimensions: { width: 10, height: 20 }, libraryDimensions: { width: 10, height: 20 }, reason: null,
  });

  const rectangle = buildFootprintPadMatches(component(), [
    instancePad('instance-rect', '2', 'component-1', observed(true), observed(null), observed(['RECT', 12, 8, 0])),
  ], footprint([libraryPad('library-rect', '2', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('RECT'), observed(12), observed(8))]));
  assert.deepEqual(rectangle.rows[0].shapeComparison, {
    typeStatus: 'match', dimensionsStatus: 'match', instanceType: 'RECT', libraryType: 'RECT',
    instanceDimensions: { width: 12, height: 8, cornerRatio: 0 }, libraryDimensions: { width: 12, height: 8 }, reason: null,
  });
});

test('keeps rounded rectangles and polygons type-only, and unsupported or non-unique shapes unknown', () => {
  const rounded = buildFootprintPadMatches(component(), [
    instancePad('instance-rounded', '1', 'component-1', observed(true), observed(null), observed(['RECT', 12, 8, 2])),
  ], footprint([libraryPad('library-rounded', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('RECT'), observed(12), observed(8))]));
  assert.deepEqual(rounded.rows[0].shapeComparison, {
    typeStatus: 'match', dimensionsStatus: 'not_comparable', instanceType: 'RECT', libraryType: 'RECT',
    instanceDimensions: { width: 12, height: 8, cornerRatio: 2 }, libraryDimensions: { width: 12, height: 8 },
    reason: 'library_corner_radius_not_exposed',
  });

  const invalidCornerRatio = buildFootprintPadMatches(component(), [
    instancePad('instance-invalid-round', '1', 'component-1', observed(true), observed(null), observed(['RECT', 12, 8, 101])),
  ], footprint([libraryPad('library-rounded', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('RECT'), observed(12), observed(8))]));
  assert.equal(invalidCornerRatio.rows[0].shapeComparison.typeStatus, 'unknown');
  assert.equal(invalidCornerRatio.rows[0].shapeComparison.reason, 'instance_shape_corner_ratio_invalid');

  const polygon = buildFootprintPadMatches(component(), [
    instancePad('instance-ngon', '1', 'component-1', observed(true), observed(null), observed(['NGON', 10, 6])),
  ], footprint([libraryPad('library-polygon', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('POLYGON'), observed(10), observed(20))]));
  assert.equal(polygon.rows[0].shapeComparison.typeStatus, 'match');
  assert.equal(polygon.rows[0].shapeComparison.dimensionsStatus, 'not_comparable');
  assert.deepEqual(polygon.rows[0].shapeComparison.instanceDimensions, { diameter: 10, sideCount: 6 });

  const complexOutline = { paths: [{ points: [[0, 0], [10, 0], [0, 10]] }] };
  const complexPolygon = buildFootprintPadMatches(component(), [
    instancePad('instance-complex-polygon', '1', 'component-1', observed(true), observed(null), observed(['POLYGON', complexOutline])),
  ], footprint([libraryPad('library-polygon', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('POLYGON'), observed(10), observed(10))]));
  assert.deepEqual(complexPolygon.rows[0].shapeComparison, {
    typeStatus: 'match', dimensionsStatus: 'not_comparable', instanceType: 'POLYGON', libraryType: 'POLYGON',
    instanceDimensions: null, libraryDimensions: { width: 10, height: 10 },
    reason: 'polygon_outline_not_exposed',
  });

  const unsupported = buildFootprintPadMatches(component(), [
    instancePad('instance-star', '1', 'component-1', observed(true), observed(null), observed(['STAR', 10, 20])),
  ], footprint([libraryPad('library-rect', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('RECT'), observed(10), observed(20))]));
  assert.equal(unsupported.rows[0].shapeComparison.typeStatus, 'unknown');

  const unsupportedLibrary = buildFootprintPadMatches(component(), [
    instancePad('instance-ngon', '1', 'component-1', observed(true), observed(null), observed(['NGON', 10, 6])),
  ], footprint([libraryPad('library-ngon', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('NGON'), observed(10), observed(20))]));
  assert.equal(unsupportedLibrary.rows[0].shapeComparison.typeStatus, 'unknown');

  const nonUnique = buildFootprintPadMatches(component(), [
    instancePad('instance-a', '1', 'component-1', observed(true), observed(null), observed(['ELLIPSE', 10, 20])),
    instancePad('instance-b', '1', 'component-1', observed(true), observed(null), observed(['ELLIPSE', 10, 20])),
  ], footprint([libraryPad('library-ellipse', '1', observed(true), observed(null), unknown('n/a'), unknown('n/a'),
    observed('ELLIPSE'), observed(10), observed(20))]));
  assert.equal(nonUnique.rows[0].shapeComparison.reason, 'pad_number_match_not_unique');
});

test('compares round and normalized slot-hole dimensions only for an exact unique Pad match', () => {
  const round = buildFootprintPadMatches(component(), [instancePad('instance-round', '1', 'component-1', observed(true), observed(['ROUND', 10]))],
    footprint([libraryPad('library-round', '1', observed(true), observed('ROUND'), observed(10))]));
  assert.deepEqual(round.rows[0].holeComparison, {
    typeStatus: 'match', dimensionsStatus: 'match', instanceType: 'ROUND', libraryType: 'ROUND',
    instanceDimensions: { diameter: 10 }, libraryDimensions: { diameter: 10 }, reason: null,
  });

  const slot = buildFootprintPadMatches(component(), [instancePad('instance-slot', '2', 'component-1', observed(true), observed(['SLOT', 2.5, 1]))],
    footprint([libraryPad('library-slot', '2', observed(true), observed('SLOT'), unknown('not_applicable'), observed({ width: 2.5, length: 1 }))]));
  assert.deepEqual(slot.rows[0].holeComparison, {
    typeStatus: 'match', dimensionsStatus: 'match', instanceType: 'SLOT', libraryType: 'SLOT',
    instanceDimensions: { width: 2.5, length: 2.5 }, libraryDimensions: { width: 2.5, length: 2.5 }, reason: null,
  });
});

test('square hole size and malformed, unknown, or non-unique hole matches stay inconclusive', () => {
  const square = buildFootprintPadMatches(component(), [instancePad('instance-square', '1', 'component-1', observed(true), observed(['RECT', 5]))],
    footprint([libraryPad('library-square', '1', observed(true), observed('RECT'), observed(5))]));
  assert.equal(square.rows[0].holeComparison.typeStatus, 'match');
  assert.equal(square.rows[0].holeComparison.dimensionsStatus, 'unknown');

  const malformed = buildFootprintPadMatches(component(), [instancePad('instance-bad', '1', 'component-1', observed(true), observed(['ROUND', 5, 99]))],
    footprint([libraryPad('library-round', '1', observed(true), observed('ROUND'), observed(5))]));
  assert.equal(malformed.rows[0].holeComparison.typeStatus, 'unknown');
  assert.equal(malformed.rows[0].holeComparison.reason, 'instance_hole_tuple_invalid');

  const fieldUnknown = buildFootprintPadMatches(component(), [instancePad('instance-unknown', '1', 'component-1', observed(true), unknown('hole_api_unavailable'))],
    footprint([libraryPad('library-round', '1', observed(true), observed('ROUND'), observed(5))]));
  assert.equal(fieldUnknown.rows[0].holeComparison.typeStatus, 'unknown');
  assert.equal(fieldUnknown.rows[0].holeComparison.reason, 'hole_api_unavailable');

  const nonUnique = buildFootprintPadMatches(component(), [
    instancePad('instance-a', '1', 'component-1', observed(true), observed(['ROUND', 5])),
    instancePad('instance-b', '1', 'component-1', observed(true), observed(['ROUND', 5])),
  ], footprint([libraryPad('library-round', '1', observed(true), observed('ROUND'), observed(5))]));
  assert.deepEqual(nonUnique.rows[0].holeComparison, {
    typeStatus: 'unknown', dimensionsStatus: 'unknown', instanceType: null, libraryType: null,
    instanceDimensions: null, libraryDimensions: null, reason: 'pad_number_match_not_unique',
  });
});

test('compares plated state only for unique Pad-number matches with observed boolean facts', () => {
  const mismatch = buildFootprintPadMatches(component(), [instancePad('instance-1', '1', 'component-1', observed(false))],
    footprint([libraryPad('library-pad-1', '1', observed(true))]));
  assert.deepEqual(mismatch.rows[0].metallizationComparison,
    { status: 'mismatch', instanceValue: false, libraryValue: true, reason: null });

  const instanceUnknown = buildFootprintPadMatches(component(), [instancePad('instance-1', '1', 'component-1', unknown('no_value'))],
    footprint([libraryPad('library-pad-1', '1', observed(false))]));
  assert.deepEqual(instanceUnknown.rows[0].metallizationComparison,
    { status: 'unknown', instanceValue: null, libraryValue: false, reason: 'instance_metallization_unknown' });

  const libraryUnknown = buildFootprintPadMatches(component(), [instancePad('instance-1', '1')],
    footprint([libraryPad('library-pad-1', '1', observed('true'))]));
  assert.deepEqual(libraryUnknown.rows[0].metallizationComparison,
    { status: 'unknown', instanceValue: true, libraryValue: null, reason: 'library_plated_unknown' });
});

test('reports an absent side and duplicate candidates without collapsing their identities', () => {
  const result = buildFootprintPadMatches(component(), [
    instancePad('instance-2a', '2'), instancePad('instance-2b', '2'), instancePad('instance-3', '3'),
  ], footprint([libraryPad('library-pad-2', '2'), libraryPad('library-pad-4', '4')]), true, observed({ count: 3 }));
  assert.deepEqual(result.summary, { unique: 0, missing: 2, ambiguous: 1, unknown: 0 });
  assert.deepEqual(result.rows.find(row => row.padNumber === '2').instancePadIds, ['instance-2a', 'instance-2b']);
  assert.equal(result.rows.find(row => row.padNumber === '2').status, 'ambiguous');
  assert.equal(result.rows.find(row => row.padNumber === '3').status, 'missing');
  assert.equal(result.rows.find(row => row.padNumber === '4').status, 'missing');

  const incomplete = buildFootprintPadMatches(component(), [instancePad('instance-3', '3')],
    footprint([libraryPad('library-pad-5', '5')]), true, unknown('pad_inventory_incomplete'));
  assert.equal(incomplete.rows[0].status, 'unknown');
  assert.equal(incomplete.rows[0].reason, 'pad_inventory_incomplete');
});

test('keeps unknown Pad numbers separate and does not assign Pads with unknown owner', () => {
  const result = buildFootprintPadMatches(component(), [
    instancePad('instance-unknown', unknown('pad_number_unavailable')),
    instancePad('owner-unknown', '5', null),
  ], footprint([libraryPad('library-unknown', unknown('library_number_unavailable'))]));
  assert.deepEqual(result.summary, { unique: 0, missing: 0, ambiguous: 0, unknown: 2 });
  assert.deepEqual(result.rows.map(row => row.status), ['unknown', 'unknown']);
  assert.deepEqual(result.rows[0].instancePadIds, ['instance-unknown']);
  assert.deepEqual(result.rows[1].libraryPadIds, ['library-unknown']);
});

test('unknown instance Pad numbers prevent unique and missing conclusions but preserve observed ambiguity', () => {
  const result = buildFootprintPadMatches(component(), [
    instancePad('instance-1', '1'),
    instancePad('instance-4a', '4'), instancePad('instance-4b', '4'),
    instancePad('instance-number-unknown', unknown('instance_pad_number_unavailable')),
  ], footprint([
    libraryPad('library-pad-1', '1'), libraryPad('library-pad-2', '2'), libraryPad('library-pad-4', '4'),
  ]), true, observed({ count: 4 }));

  assert.deepEqual(result.summary, { unique: 0, missing: 0, ambiguous: 1, unknown: 3 });
  assert.equal(result.rows.find(row => row.padNumber === '1').reason, 'instance_pad_number_unknown');
  assert.equal(result.rows.find(row => row.padNumber === '2').status, 'unknown');
  assert.equal(result.rows.find(row => row.padNumber === '4').status, 'ambiguous');
  assert.equal(result.rows.find(row => row.padNumber === '4').metallizationComparison.reason, 'pad_number_match_not_unique');
  assert.equal(result.rows.find(row => row.instancePadIds.includes('instance-number-unknown')).reason,
    'instance_pad_number_unavailable');
});

test('unknown footprint-library Pad numbers prevent unique and missing conclusions', () => {
  const result = buildFootprintPadMatches(component(), [
    instancePad('instance-1', '1'), instancePad('instance-2', '2'),
  ], footprint([
    libraryPad('library-pad-1', '1'), libraryPad('library-number-unknown', unknown('library_pad_number_unavailable')),
  ]), true, observed({ count: 2 }));

  assert.deepEqual(result.summary, { unique: 0, missing: 0, ambiguous: 0, unknown: 3 });
  assert.equal(result.rows.find(row => row.padNumber === '1').reason, 'library_pad_number_unknown');
  assert.equal(result.rows.find(row => row.padNumber === '2').status, 'unknown');
  assert.equal(result.rows.find(row => row.libraryPadIds.includes('library-number-unknown')).reason,
    'library_pad_number_unavailable');
});

test('preserves unknown when the footprint identity or geometry is unavailable', () => {
  const result = buildFootprintPadMatches(component(), [instancePad('instance-1', '1')], {
    ...footprint([libraryPad('library-pad-1', '1')]),
    uuid: observed('other-footprint'),
  });
  assert.deepEqual(result.summary, { unique: 0, missing: 0, ambiguous: 0, unknown: 1 });
  assert.equal(result.rows[0].reason, 'footprint_identity_mismatch_or_unavailable');
  assert.deepEqual(result.rows[0].instancePadIds, ['instance-1']);
});

test('refuses per-instance matching when the component identity is not unique', () => {
  const result = buildFootprintPadMatches(component(), [instancePad('instance-1', '1')],
    footprint([libraryPad('library-pad-1', '1')]), false);
  assert.deepEqual(result.summary, { unique: 0, missing: 0, ambiguous: 0, unknown: 1 });
  assert.equal(result.rows[0].reason, 'component_identity_not_unique');
});
