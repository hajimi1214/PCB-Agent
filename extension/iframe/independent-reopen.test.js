import assert from 'node:assert/strict';
import test from 'node:test';
import { createPendingReopenReceipt, persistPendingReopenReceipt, restorePendingReopenReceipt,
  safeReopenSummary, verifyIndependentReopenReceipt } from './independent-reopen.js';

const target = { target_sha256: 'a'.repeat(64) };
const writeback = {
  status: 'save_requested', attempt_id: 'attempt-1', plan_sha256: 'b'.repeat(64),
  created: [{ id: 'opaque-created-id' }],
};

test('creates a pending receipt without claiming an independent reopen', () => {
  const pending = createPendingReopenReceipt({ writebackReceipt: writeback, target });
  assert.equal(pending.schema, 'pcb-agent-independent-reopen/1');
  assert.equal(pending.status, 'pending');
  assert.equal(pending.independent_session, 'not_observed');
  assert.equal(safeReopenSummary(pending).target_sha256, target.target_sha256);
});

test('passes only with a trusted distinct session and matching capture', () => {
  const pending = createPendingReopenReceipt({ writebackReceipt: writeback, target });
  const result = verifyIndependentReopenReceipt(pending, {
    trusted_adapter: true, write_session_id: 'session-before', new_session_id: 'session-after',
    target_sha256: target.target_sha256, reopened_capture_sha256: 'c'.repeat(64),
  });
  assert.equal(result.status, 'pass');
  assert.equal(result.independent_session, 'verified_distinct');
  assert.equal(Object.hasOwn(result, 'new_session_id'), false);
});

test('rejects same-session and target-drift observations', () => {
  const pending = createPendingReopenReceipt({ writebackReceipt: writeback, target });
  assert.equal(verifyIndependentReopenReceipt(pending, {
    trusted_adapter: true, write_session_id: 'same', new_session_id: 'same',
    target_sha256: target.target_sha256, reopened_capture_sha256: 'c'.repeat(64),
  }).status, 'not_verified');
  assert.equal(verifyIndependentReopenReceipt(pending, {
    trusted_adapter: true, write_session_id: 'before', new_session_id: 'after',
    target_sha256: 'd'.repeat(64), reopened_capture_sha256: 'c'.repeat(64),
  }).status, 'not_verified');
});

test('keeps missing or untrusted observations unknown/not verified', () => {
  const pending = createPendingReopenReceipt({ writebackReceipt: writeback, target });
  assert.equal(verifyIndependentReopenReceipt(pending, null).status, 'unknown');
  assert.equal(verifyIndependentReopenReceipt(pending, {
    trusted_adapter: false, write_session_id: 'before', new_session_id: 'after',
    target_sha256: target.target_sha256, reopened_capture_sha256: 'c'.repeat(64),
  }).status, 'not_verified');
});

test('persists and restores a pending receipt without exposing a completed reopen', async () => {
  const values = new Map();
  const storage = {
    async setExtensionUserConfig(key, value) { values.set(key, structuredClone(value)); return true; },
    async getExtensionUserConfig(key) { return values.get(key) ?? null; },
  };
  const pending = createPendingReopenReceipt({ writebackReceipt: writeback, target });
  await persistPendingReopenReceipt(storage, pending);
  const restored = await restorePendingReopenReceipt(storage);
  assert.deepEqual(restored, pending);
  assert.equal(safeReopenSummary(restored).status, 'pending');
  assert.equal(verifyIndependentReopenReceipt(restored, null).status, 'unknown');
});
