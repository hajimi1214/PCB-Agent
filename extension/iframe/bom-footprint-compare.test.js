import assert from 'node:assert/strict';
import test from 'node:test';
import { compareFootprintPadDefinitions } from './bom-footprint-compare.js';

const pad = (padNumber, overrides = {}) => ({
  padId: `pad-${padNumber}`,
  padNumber,
  type: 'NORMAL',
  shape: 'RECT',
  plated: false,
  x: 10,
  y: 20,
  rotation: 0,
  width: 30,
  height: 40,
  layerIds: [1],
  ...overrides,
});

const footprint = (uuid, pads) => ({
  uuid,
  libraryUuid: 'library',
  geometry: { uuid, pads },
});

test('matching unique Pad definitions ignore generated IDs and bounding boxes', () => {
  const original = footprint('original', [
    pad('1', { bbox: { minX: 0, maxX: 1 } }),
    pad('2', { holeType: 'ROUND', holeDiameter: 12, plated: true, layerIds: [1, 2] }),
  ]);
  const candidate = footprint('candidate', [
    pad('2', { padId: 'different-id', holeType: 'ROUND', holeDiameter: 12, plated: true, layerIds: [2, 1] }),
    pad('1', { bbox: { minX: -99, maxX: 99 } }),
  ]);

  assert.deepEqual(compareFootprintPadDefinitions(original, candidate), {
    status: 'match', comparedPadCount: 2,
    pads: [
      { padNumber: '1', status: 'match', differingFields: [] },
      { padNumber: '2', status: 'match', differingFields: [] },
    ],
    reason: null,
  });
});

test('different Pad identities or geometry are a definite mismatch', () => {
  const report = compareFootprintPadDefinitions(
    footprint('original', [pad('1'), pad('2')]),
    footprint('candidate', [pad('1', { x: 11 }), pad('3')]),
  );

  assert.equal(report.status, 'mismatch');
  assert.equal(report.comparedPadCount, 1);
  assert.deepEqual(report.pads, [
    { padNumber: '1', status: 'mismatch', differingFields: ['x'] },
    { padNumber: '2', status: 'mismatch', differingFields: ['padNumber'] },
    { padNumber: '3', status: 'mismatch', differingFields: ['padNumber'] },
  ]);
});

test('duplicate or missing Pad numbers and geometry identity mismatch stay unknown', () => {
  const original = footprint('original', [pad('1'), pad('1')]);
  const candidate = footprint('candidate', [pad('1')]);
  assert.equal(compareFootprintPadDefinitions(original, candidate).status, 'unknown');

  const missingNumber = footprint('original', [{ ...pad('1'), padNumber: '' }]);
  assert.equal(compareFootprintPadDefinitions(missingNumber, candidate).status, 'unknown');
  assert.equal(compareFootprintPadDefinitions(footprint('original', []), candidate).status, 'unknown');

  const missingGeometry = footprint('original', [{ ...pad('1'), width: undefined }]);
  const missingFieldReport = compareFootprintPadDefinitions(missingGeometry, candidate);
  assert.equal(missingFieldReport.status, 'unknown');
  assert.deepEqual(missingFieldReport.pads[0].differingFields, ['width']);

  const wrongIdentity = { ...original, geometry: { ...original.geometry, uuid: 'unexpected' } };
  const report = compareFootprintPadDefinitions(wrongIdentity, candidate);
  assert.equal(report.status, 'unknown');
  assert.equal(report.reason, 'footprint_geometry_identity_mismatch_or_unavailable');
});
