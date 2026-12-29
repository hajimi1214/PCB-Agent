import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNativeRoutingRequest,
  cancelNativeRouting,
  getNativeRoutingStatus,
  nativeRoutingSaveEligible,
  startNativeRouting,
} from './native-routing.js';

const observed = value => ({ status: 'observed', value, reason: null });

function layer(id, type, layerStatus) {
  return { id: observed(id), type: observed(type), layerStatus: observed(layerStatus) };
}

function snapshot(overrides = {}) {
  return {
    status: 'observed',
    statistics: { copperLayers: observed({ count: 3, scope: 'current_pcb_document' }) },
    details: { layers: [
      layer(1, 'SIGNAL', 1), layer(3, 'PLANE', 2), layer(4, 'PLANE', 0),
      layer(2, 'SIGNAL', 1), layer(5, 'SILKSCREEN', 1),
    ] },
    ...overrides,
  };
}

function ratlineCapture(rows = [{ net: 'GND' }, { net: 'SDA' }, { net: 'GND' }], overrides = {}) {
  return {
    status: 'observed', reason: null, total: rows.length, reportedTotal: null,
    rows, complete: true, truncated: false, ...overrides,
  };
}

test('builds an explicit request from enabled captured copper layers and deduplicated ratline nets', () => {
  assert.deepEqual(buildNativeRoutingRequest(snapshot(), ratlineCapture()), {
    RoutingNets: ['GND', 'SDA'],
    layers: [1, 3, 2],
    existingPrimitiveMode: 'keep',
    optimization: 1,
  });
});

test('rejects unknown, incomplete, truncated, and inconsistent ratline captures', () => {
  const invalidCaptures = [
    ratlineCapture([], { status: 'unknown' }),
    ratlineCapture([{ net: 'GND' }], { complete: false }),
    ratlineCapture([{ net: 'GND' }], { truncated: true }),
    ratlineCapture([{ net: 'GND' }], { reason: 'ratline_page_limit_reached' }),
    ratlineCapture([{ net: 'GND' }], { total: 2 }),
    ratlineCapture([{ net: '  ' }]),
  ];
  for (const capture of invalidCaptures) {
    assert.throws(() => buildNativeRoutingRequest(snapshot(), capture),
      error => error.code === 'native_routing_ratline_capture_incomplete');
  }
});

test('rejects no-ratline and no-enabled-copper states before producing a request', () => {
  assert.throws(() => buildNativeRoutingRequest(snapshot(), ratlineCapture([], { reportedTotal: 0 })),
    error => error.code === 'native_routing_no_ratlines');

  const noEnabledLayers = snapshot({
    statistics: { copperLayers: observed({ count: 0, scope: 'current_pcb_document' }) },
    details: { layers: [layer(4, 'PLANE', 0)] },
  });
  assert.throws(() => buildNativeRoutingRequest(noEnabledLayers, ratlineCapture([{ net: 'GND' }])),
    error => error.code === 'native_routing_no_enabled_copper_layers');
});

test('rejects incomplete or inconsistent layer facts', () => {
  const incomplete = snapshot({ statistics: { copperLayers: { status: 'unknown', value: null, reason: 'unread' } } });
  assert.throws(() => buildNativeRoutingRequest(incomplete, ratlineCapture()),
    error => error.code === 'native_routing_layer_inventory_incomplete');

  const inconsistent = snapshot({
    statistics: { copperLayers: observed({ count: 2, scope: 'current_pcb_document' }) },
  });
  assert.throws(() => buildNativeRoutingRequest(inconsistent, ratlineCapture()),
    error => error.code === 'native_routing_layer_inventory_incomplete');
});

test('starts only a validated explicit-net request and returns only the job handle', async () => {
  const request = buildNativeRoutingRequest(snapshot(), ratlineCapture());
  let received;
  const started = await startNativeRouting({ pcb_Document: {
    async startAutoRouting(value) { received = value; return { jobId: 'route_job_1', logs: ['private'] }; },
  } }, request);
  assert.deepEqual(received, request);
  assert.deepEqual(started, { jobId: 'route_job_1' });

  await assert.rejects(startNativeRouting({ pcb_Document: {
    async startAutoRouting() { throw Object.assign(new Error('private project path'), { code: 'NATIVE_BUSY' }); },
  } }, { ...request, RoutingNets: [] }), error => error.code === 'native_routing_request_invalid');
});

test('status validation returns only safe fields and strips raw errors and logs', async () => {
  const privateText = 'private project path and net names';
  const status = await getNativeRoutingStatus({ pcb_Document: {
    async getAutoJobStatus() {
      return {
        jobId: 'route_job_1', state: 'failed', progress: 63, partial: true,
        error: { code: 'ROUTE_FAILED', message: privateText }, logs: [privateText],
      };
    },
  } }, 'route_job_1');
  assert.deepEqual(status, {
    jobId: 'route_job_1', state: 'failed', progress: 63, partial: true,
    error: { code: 'ROUTE_FAILED' },
  });
  assert.equal(JSON.stringify(status).includes(privateText), false);
});

test('rejects malformed job status and sanitizes thrown API errors', async () => {
  await assert.rejects(getNativeRoutingStatus({ pcb_Document: {
    async getAutoJobStatus() { return { jobId: 'another_job', state: 'running', progress: 20 }; },
  } }, 'route_job_1'), error => error.code === 'native_routing_job_status_invalid');

  const privateText = 'private user directory';
  await assert.rejects(startNativeRouting({ pcb_Document: {
    async startAutoRouting() { throw Object.assign(new Error(privateText), { code: 'NATIVE_BUSY' }); },
  } }, buildNativeRoutingRequest(snapshot(), ratlineCapture())), error =>
    error.code === 'NATIVE_BUSY' && error.message === 'NATIVE_BUSY' && !error.message.includes(privateText));
});

test('cancel validates and returns only the native boolean result', async () => {
  assert.equal(await cancelNativeRouting({ pcb_Document: { async cancelAutoJob() { return false; } } }, 'route_job_1'), false);
  await assert.rejects(cancelNativeRouting({ pcb_Document: { async cancelAutoJob() { return 'false'; } } }, 'route_job_1'),
    error => error.code === 'native_routing_cancel_result_invalid');
});

test('saves only a completed job with explicit partial=false', () => {
  assert.equal(nativeRoutingSaveEligible({ state: 'completed', partial: false }), true);
  assert.equal(nativeRoutingSaveEligible({ state: 'completed', partial: null }), false);
  assert.equal(nativeRoutingSaveEligible({ state: 'completed', partial: true }), false);
  assert.equal(nativeRoutingSaveEligible({ state: 'failed', partial: false }), false);
});
