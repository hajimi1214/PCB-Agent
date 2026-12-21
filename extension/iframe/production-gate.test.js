import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProductionGate } from './production-gate.js';

test('production gate remains not ready for a software-only candidate', () => {
  const result = buildProductionGate({ candidateEligible: true, softwareVerification: 'pass' });
  assert.equal(result.schema, 'pcb-agent-production-gate/1');
  assert.equal(result.status, 'not_ready');
  assert.equal(result.ready_for_production, false);
  assert.equal(result.passed_gates, 1);
  assert.equal(result.gates.find(item => item.id === 'native_writeback').status, 'not_performed');
});

test('production gate records an unknown writeback without allowing replay', () => {
  const result = buildProductionGate({
    candidateEligible: true, softwareVerification: 'pass', isolatedTargetBound: true,
    nativeWriteback: { status: 'outcome_unknown' },
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.ready_for_production, false);
  assert.equal(result.gates.find(item => item.id === 'native_writeback').status, 'unknown');
});

test('production gate distinguishes a persisted pending reopen from no attempt', () => {
  const result = buildProductionGate({ independentReopen: { status: 'pending' } });
  const gate = result.gates.find(item => item.id === 'independent_reopen');
  assert.equal(gate.status, 'not_verified');
  assert.match(gate.reason, /pending/);
});

test('production gate requires every independent acceptance gate', () => {
  const result = buildProductionGate({
    candidateEligible: true, softwareVerification: 'pass', isolatedTargetBound: true,
    nativeWriteback: { status: 'save_requested', attempt_id: 'attempt-1' },
    nativeDrc: { status: 'observed', state: 'passed' },
    electricalConnectivity: 'pass', manufacturingValidation: 'pass', savePersistence: 'verified',
    independentReopen: { status: 'pass' },
  });
  assert.equal(result.status, 'pass');
  assert.equal(result.ready_for_production, true);
  assert.equal(result.passed_gates, result.total_gates);
});
