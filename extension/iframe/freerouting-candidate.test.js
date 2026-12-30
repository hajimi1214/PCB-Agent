import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFreeroutingImportGuardPlan, decodeCandidateSes, encodeDsnFile,
  verifyFreeroutingImportReadback } from './freerouting-candidate.js';
import { sha256Hex } from './ipc.js';

test('encodes only a bounded valid Specctra DSN file', async () => {
  const bytes = new TextEncoder().encode('(pcb board)\n');
  const encoded = await encodeDsnFile({ size: bytes.length, arrayBuffer: async () => bytes.buffer });
  assert.equal(atob(encoded), new TextDecoder().decode(bytes));
});

test('rejects an oversized DSN before sending it to the kernel', async () => {
  await assert.rejects(
    encodeDsnFile({ size: 650_001, arrayBuffer: async () => new ArrayBuffer(0) }),
    /freerouting_candidate_input_limit_exceeded/,
  );
});

test('reports a missing DSN export separately from an oversized file', async () => {
  await assert.rejects(encodeDsnFile(undefined), /freerouting_candidate_input_unavailable/);
});

test('checks SES bytes and digest before offering the candidate for download', async () => {
  const ses = new TextEncoder().encode('(session demo (routes (network_out)))\n');
  const result = {
    schema: 'pcb-agent-freerouting-candidate/1',
    status: 'candidate_ready',
    algorithm: 'freerouting_local_cli',
    output_bytes: ses.length,
    output_ses_sha256: await sha256Hex(ses),
    ses_base64: Buffer.from(ses).toString('base64'),
    eda_written: false,
    native_drc: 'not_performed',
    independent_verification: 'not_performed',
  };
  assert.deepEqual(await decodeCandidateSes(result), ses);
  await assert.rejects(decodeCandidateSes({ ...result, output_bytes: ses.length + 1 }),
    /freerouting_candidate_result_invalid/);
  const target = { target_sha256: 'a'.repeat(64), project: { native_id: 'p' }, board: { native_id: 'b' },
    documents: [{ kind: 'pcb', native_id: 'pcb' }] };
  const plan = await buildFreeroutingImportGuardPlan(target, result);
  assert.equal(plan.target, target);
  assert.equal(plan.candidate_sha256, result.output_ses_sha256);
  assert.equal(plan.plan_sha256.length, 64);
  assert.equal(plan.schema, 'pcb-agent-freerouting-import-attempt/1');
  await assert.rejects(buildFreeroutingImportGuardPlan({ ...target, target_sha256: 'bad' }, result),
    /freerouting_candidate_result_invalid/);
});

function readbackSnapshot({ componentX = 10, routeLines = ['T1'], outline = 'outline-a',
  inventoryStatus = 'observed' } = {}) {
  const observed = value => ({ status: 'observed', value, reason: null });
  const count = value => observed({ count: value, scope: 'current_pcb_document' });
  const staticRows = [
    { primitiveId: 'C1', type: 'Component', layerId: 1 },
    { primitiveId: 'P1', type: 'Pad', layerId: 1 },
    { primitiveId: 'O1', type: 'Polyline', layerId: 11 },
  ];
  const routeRows = routeLines.map((primitiveId, index) => ({ primitiveId, type: 'Line', layerId: 1 + index % 2 }));
  const primitiveInventory = [...staticRows, ...routeRows];
  const copperPrimitives = [
    ...routeLines.map((primitiveId, index) => ({ kind: 'line', primitiveId: observed(primitiveId),
      layer: observed(1 + index % 2), startX: observed(index), endX: observed(index + 1) })),
    { kind: 'board_outline', primitiveId: observed('O1'), layer: observed(11), polygonSource: observed(outline) },
  ];
  const statistics = {
    components: count(1), physicalPads: count(1), nets: count(1), copperLayers: count(2),
    trackPrimitives: count(routeLines.length), vias: count(0), boardOutlines: count(1), copperPours: count(0),
    pouredCopperRegions: count(0), constraintRegions: count(0),
    primitiveInventory: inventoryStatus === 'observed' ? count(primitiveInventory.length)
      : { status: 'unknown', value: null, reason: 'test_inventory_unknown' },
  };
  return { status: 'observed', statistics, details: {
    components: [{ primitiveId: observed('C1'), designator: observed('U1'), x: observed(componentX), y: observed(20) }],
    pads: [{ primitiveId: observed('P1'), number: observed('1'), net: observed('N1'), x: observed(1), y: observed(2) }],
    nets: [{ name: observed('N1'), length: observed(routeLines.length) }],
    layers: [
      { id: observed(1), type: observed('SIGNAL'), layerStatus: observed(1) },
      { id: observed(2), type: observed('SIGNAL'), layerStatus: observed(1) },
      { id: observed(11), type: observed('OTHER'), layerStatus: observed(1) },
    ],
    copperPrimitives, pouredCopperRegions: [], constraintRegions: [], primitiveInventory,
  } };
}

test('verifies FreeRouting readback changes only routed copper inventory', () => {
  const before = readbackSnapshot();
  const after = readbackSnapshot({ routeLines: ['T1', 'T2'] });
  assert.deepEqual(verifyFreeroutingImportReadback(before, after), {
    status: 'pass', reason: null, route_primitive_count_before: 1, route_primitive_count_after: 2,
  });
});

test('rejects non-routing component or board-outline changes after SES import', () => {
  assert.equal(verifyFreeroutingImportReadback(readbackSnapshot(), readbackSnapshot({ componentX: 11 })).reason,
    'freerouting_readback_nonrouting_changed');
  assert.equal(verifyFreeroutingImportReadback(readbackSnapshot(), readbackSnapshot({ outline: 'outline-b' })).reason,
    'freerouting_readback_nonrouting_changed');
});

test('does not claim SES readback verification when primitive coverage is unknown', () => {
  const after = readbackSnapshot({ inventoryStatus: 'unknown' });
  assert.deepEqual(verifyFreeroutingImportReadback(readbackSnapshot(), after), {
    status: 'unknown', reason: 'freerouting_readback_statistic_inventory_incomplete',
  });
});

test('fails closed when readback inventory contains an unserializable value', () => {
  const after = readbackSnapshot();
  after.details.components[0].unstable = undefined;
  assert.deepEqual(verifyFreeroutingImportReadback(readbackSnapshot(), after), {
    status: 'unknown', reason: 'freerouting_readback_inventory_unserializable',
  });
});
