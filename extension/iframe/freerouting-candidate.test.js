import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFreeroutingImportGuardPlan, decodeCandidateSes, encodeDsnFile } from './freerouting-candidate.js';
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
