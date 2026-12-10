import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRatlineEndpointSelection } from './ratline-endpoint-selection.js';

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
