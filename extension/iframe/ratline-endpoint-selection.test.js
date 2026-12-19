import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRatlineRoutingPairs,
  ratlineRowsSignature,
  resolveRatlineEndpointSelection,
} from './ratline-endpoint-selection.js';

const observedPad = id => ({ primitiveId: { status: 'observed', value: id } });

test('resolves only two distinct uniquely captured observed endpoint Pads', () => {
  const result = resolveRatlineEndpointSelection({ startId: 'pad-a', endId: 'pad-b' }, [
    observedPad('pad-a'), observedPad('pad-b'),
  ]);
  assert.deepEqual(result, { status: 'observed', startId: 'pad-a', endId: 'pad-b', ids: ['pad-a', 'pad-b'] });
});

test('keeps missing, duplicate, same, and unknown endpoint identities non-actionable', () => {
  assert.equal(resolveRatlineEndpointSelection({ startId: '', endId: 'pad-b' }, [observedPad('pad-b')]).reason,
    'endpoint_id_unavailable');
  assert.equal(resolveRatlineEndpointSelection({ startId: 'pad-a', endId: 'pad-a' }, [observedPad('pad-a')]).reason,
    'endpoint_ids_not_distinct');
  assert.equal(resolveRatlineEndpointSelection({ startId: 'pad-a', endId: 'pad-b' }, [
    observedPad('pad-a'), observedPad('pad-a'), observedPad('pad-b'),
  ]).reason, 'endpoint_pad_ambiguous');
  assert.equal(resolveRatlineEndpointSelection({ startId: 'pad-a', endId: 'pad-b' }, [
    observedPad('pad-a'), { primitiveId: { status: 'unknown', reason: 'not_observed' } },
  ]).reason, 'endpoint_pad_not_uniquely_captured');
  assert.equal(resolveRatlineEndpointSelection({ startId: 'pad-a', endId: 'pad-b' }, null).reason,
    'pad_capture_unavailable');
});

test('builds a whole routing batch only from a complete capture and unique pads', () => {
  const capture = { status: 'observed', complete: true, truncated: false, rows: [
    { primitiveId: 'ratline-a', net: 'SIG', startId: 'pad-a', endId: 'pad-b' },
  ] };
  assert.deepEqual(buildRatlineRoutingPairs(capture, [observedPad('pad-a'), observedPad('pad-b')]), {
    status: 'observed', reason: null,
    pairs: [{ ratline_id: 'ratline-a', net_name: 'SIG',
      start_pad_id: 'pad-a', end_pad_id: 'pad-b' }],
  });
  assert.equal(buildRatlineRoutingPairs({ ...capture, truncated: true }, [
    observedPad('pad-a'), observedPad('pad-b'),
  ]).reason, 'ratline_inventory_incomplete');
  const duplicatePair = { ...capture, rows: [capture.rows[0], {
    primitiveId: 'ratline-b', net: 'SIG', startId: 'pad-b', endId: 'pad-a',
  }] };
  assert.equal(buildRatlineRoutingPairs(duplicatePair, [
    observedPad('pad-a'), observedPad('pad-b'),
  ]).reason, 'ratline_endpoint_pair_duplicated');
  assert.deepEqual(buildRatlineRoutingPairs(capture, [observedPad('pad-a')]), {
    status: 'unknown', reason: 'endpoint_pad_not_uniquely_captured', pairs: [],
  });
});

test('compares normalized ratline rows with fractional coordinates deterministically', () => {
  const row = { primitiveId: 'r1', net: 'SIG', startId: 'p1', endId: 'p2',
    start: { x: 0.125, y: 1.75 }, end: { x: 2.5, y: 3.625 }, length: 2.734863, locked: false };
  assert.equal(ratlineRowsSignature([row]), ratlineRowsSignature([{ ...row }]));
  assert.notEqual(ratlineRowsSignature([row]), ratlineRowsSignature([{ ...row, start: { ...row.start, x: 0.126 } }]));
  assert.equal(ratlineRowsSignature([{ ...row, start: { ...row.start, x: Number.NaN } }]), null);
});
