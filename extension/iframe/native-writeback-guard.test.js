import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeWritebackGuard } from './native-writeback-guard.js';

const target = () => ({
  project: { native_id: 'project-1' }, board: { native_id: 'board-1' },
  documents: [{ kind: 'pcb', native_id: 'pcb-1' }], target_sha256: 'b'.repeat(64),
});

function plan(planDigest = 'a'.repeat(64), targetDigest = 'b'.repeat(64)) {
  return { plan_sha256: planDigest, target: { target_sha256: targetDigest } };
}

function storageFixture({ writeResult = true, readTransform = value => value } = {}) {
  const values = new Map();
  const storage = {
    getExtensionUserConfig: async key => readTransform(values.get(key)),
    setExtensionUserConfig: async (key, value) => {
      if (writeResult) values.set(key, structuredClone(value));
      return writeResult;
    },
  };
  return { storage, values };
}

test('requires the official persistent extension storage API', () => {
  assert.throws(() => createNativeWritebackGuard({}),
    error => error.code === 'design_apply_guard_storage_unavailable');
});

test('persists a pending single attempt and blocks writes after an unresolved restart', async () => {
  const fixture = storageFixture();
  const beforeRestart = createNativeWritebackGuard(fixture.storage);
  await beforeRestart.inspect(target(), plan());
  const attempt = await beforeRestart.begin(target(), plan());
  const afterRestart = createNativeWritebackGuard(fixture.storage);
  await assert.rejects(afterRestart.inspect(target(), plan('c'.repeat(64))),
    error => error.code === 'design_apply_recovery_required');
  const record = fixture.values.get(attempt.key);
  assert.equal(record.attempts[0].status, 'pending');
});

test('recovers a marked native routing job with a settle-ready handle', async () => {
  const fixture = storageFixture();
  const beforeRestart = createNativeWritebackGuard(fixture.storage);
  const attempt = await beforeRestart.begin(target(), plan());
  const jobId = 'routing_job-42';
  await beforeRestart.attachNativeRoutingJob(attempt, jobId);

  const afterRestart = createNativeWritebackGuard(fixture.storage);
  const recovered = await afterRestart.findPendingNativeRoutingJob(target());
  assert.deepEqual(recovered, { handle: attempt, jobId });
  assert.equal(fixture.values.get(attempt.key).attempts[0].native_attempt_id,
    'pcb-agent-native-routing-job-v1:' + jobId);
  await afterRestart.settle(recovered.handle, { status: 'rolled_back', nativeAttemptId: jobId });
  assert.equal(fixture.values.get(attempt.key).attempts[0].status, 'rolled_back');
});

test('rejects a recovery handle with a forged journal key', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  const attempt = await guard.begin(target(), plan());
  await assert.rejects(guard.settle({ ...attempt, key: attempt.key + '/different' },
    { status: 'rolled_back' }), error => error.code === 'design_apply_guard_settlement_invalid');
  assert.equal(fixture.values.get(attempt.key).attempts[0].status, 'pending');
});

test('returns null when the journal has no unresolved attempts', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  assert.equal(await guard.findPendingNativeRoutingJob(target()), null);
  const attempt = await guard.begin(target(), plan());
  await guard.settle(attempt, { status: 'rolled_back' });
  assert.equal(await guard.findPendingNativeRoutingJob(target()), null);
});

test('refuses to treat an unrelated pending attempt as a native routing job', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  await guard.begin(target(), plan());
  await assert.rejects(guard.findPendingNativeRoutingJob(target()),
    error => error.code === 'design_apply_guard_native_job_unavailable');
});

test('fails closed on multiple unresolved attempts and unknown routing outcomes', async t => {
  await t.test('multiple pending attempts', async () => {
    const fixture = storageFixture();
    const guard = createNativeWritebackGuard(fixture.storage);
    const attempt = await guard.begin(target(), plan());
    const journal = fixture.values.get(attempt.key);
    fixture.values.set(attempt.key, { ...journal, attempts: [...journal.attempts, {
      ...journal.attempts[0], attempt_id: 'second-attempt',
    }] });
    await assert.rejects(guard.findPendingNativeRoutingJob(target()),
      error => error.code === 'design_apply_guard_native_job_ambiguous');
  });

  await t.test('outcome unknown', async () => {
    const fixture = storageFixture();
    const guard = createNativeWritebackGuard(fixture.storage);
    const attempt = await guard.begin(target(), plan());
    await guard.attachNativeRoutingJob(attempt, 'routing_job-unknown');
    await guard.settle(attempt, { status: 'outcome_unknown', nativeAttemptId: 'routing_job-unknown',
      errorCode: 'native_routing_result_unknown' });
    await assert.rejects(guard.findPendingNativeRoutingJob(target()),
      error => error.code === 'design_apply_guard_native_job_ambiguous');
  });
});

test('rejects invalid and duplicate native routing job IDs', async t => {
  await t.test('invalid SDK job ID', async () => {
    const fixture = storageFixture();
    const guard = createNativeWritebackGuard(fixture.storage);
    const attempt = await guard.begin(target(), plan());
    await assert.rejects(guard.attachNativeRoutingJob(attempt, 'bad/job-id'),
      error => error.code === 'design_apply_guard_native_job_id_invalid');
  });

  await t.test('duplicate SDK job ID', async () => {
    const fixture = storageFixture();
    const guard = createNativeWritebackGuard(fixture.storage);
    const first = await guard.begin(target(), plan());
    await guard.attachNativeRoutingJob(first, 'routing_job-duplicate');
    await guard.settle(first, { status: 'rolled_back', nativeAttemptId: 'routing_job-duplicate' });
    const second = await guard.begin(target(), plan('c'.repeat(64)));
    await assert.rejects(guard.attachNativeRoutingJob(second, 'routing_job-duplicate'),
      error => error.code === 'design_apply_guard_native_job_id_duplicate');
  });

  await t.test('malformed persisted SDK job ID', async () => {
    const fixture = storageFixture();
    const guard = createNativeWritebackGuard(fixture.storage);
    const attempt = await guard.begin(target(), plan());
    await guard.attachNativeRoutingJob(attempt, 'routing_job-valid');
    const journal = fixture.values.get(attempt.key);
    journal.attempts[0].native_attempt_id = 'pcb-agent-native-routing-job-v1:bad/job-id';
    fixture.values.set(attempt.key, journal);
    await assert.rejects(guard.findPendingNativeRoutingJob(target()),
      error => error.code === 'design_apply_guard_native_job_id_invalid');
  });
});

test('serializes concurrent begin calls for one Board and preserves one pending attempt', async () => {
  const fixture = storageFixture();
  const firstGuard = createNativeWritebackGuard(fixture.storage);
  const secondGuard = createNativeWritebackGuard(fixture.storage);
  const results = await Promise.allSettled([
    firstGuard.begin(target(), plan()), secondGuard.begin(target(), plan('c'.repeat(64))),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected');
  assert.equal(rejected.reason.code, 'design_apply_recovery_required');
  const journal = [...fixture.values.values()][0];
  assert.equal(journal.attempts.length, 1);
  assert.equal(journal.attempts[0].status, 'pending');
});

test('records successful attempts, rejects exact plan replay, and allows a new plan', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  const attempt = await guard.begin(target(), plan());
  await guard.settle(attempt, { status: 'save_requested', nativeAttemptId: 'native-attempt-1' });
  await assert.rejects(guard.inspect(target(), plan()),
    error => error.code === 'design_apply_duplicate_attempt');
  await guard.inspect(target(), plan('c'.repeat(64)));
});

test('persists unknown outcomes and blocks any later write to the same Board', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  const attempt = await guard.begin(target(), plan());
  await guard.settle(attempt, { status: 'outcome_unknown', nativeAttemptId: 'native-attempt-1',
    errorCode: 'design_apply_save_failed' });
  await assert.rejects(guard.inspect(target(), plan('c'.repeat(64))),
    error => error.code === 'design_apply_recovery_required');
});

test('allows a retry only after the previous attempt was confirmed rolled back', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  const attempt = await guard.begin(target(), plan());
  await guard.settle(attempt, { status: 'rolled_back', nativeAttemptId: 'native-attempt-1' });
  await guard.inspect(target(), plan());
});

test('does not discard successful plan digests when the bounded journal fills', async () => {
  const fixture = storageFixture();
  const guard = createNativeWritebackGuard(fixture.storage);
  const first = await guard.begin(target(), plan());
  await guard.settle(first, { status: 'save_requested' });
  for (let index = 1; index < 256; index += 1) {
    const digest = index.toString(16).padStart(64, '0');
    const attempt = await guard.begin(target(), plan(digest));
    await guard.settle(attempt, { status: 'save_requested' });
  }
  await assert.rejects(guard.begin(target(), plan('f'.repeat(64))),
    error => error.code === 'design_apply_guard_history_full');
  await assert.rejects(guard.inspect(target(), plan('f'.repeat(64))),
    error => error.code === 'design_apply_guard_history_full');
  await assert.rejects(guard.inspect(target(), plan()),
    error => error.code === 'design_apply_duplicate_attempt');
});

test('fails closed on storage write failure or corrupt persisted records', async t => {
  await t.test('write failure', async () => {
    const fixture = storageFixture({ writeResult: false });
    const guard = createNativeWritebackGuard(fixture.storage);
    await assert.rejects(guard.begin(target(), plan()),
      error => error.code === 'design_apply_guard_storage_write_failed');
  });
  await t.test('corrupt record', async () => {
    const fixture = storageFixture({ readTransform: () => ({ schema: 'bad' }) });
    const guard = createNativeWritebackGuard(fixture.storage);
    await assert.rejects(guard.inspect(target(), plan()),
      error => error.code === 'design_apply_guard_record_invalid');
  });
});
