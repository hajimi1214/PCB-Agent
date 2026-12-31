import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KernelConnection, createTaskId, deriveSessionKey, hmacSha256Hex, responseAuthMac,
} from './ipc.js';
import { buildHostPreflight, summarizeChunkedIpcCapability } from './host-preflight.js';
import { ModelValidationTasks, taskConnectionRecoveryMessage } from './tasks.js';

const TOKEN = 'K'.repeat(43);
const PROTOCOL = 'pcb-agent-ipc/1';

function kernelHostPreflight(client) {
  return buildHostPreflight({
    hostTransport: {
      status: client.connected ? 'connected' : 'unknown',
      chunked_ipc: client.chunkedIpcCapabilityStatus,
    },
    capture: { status: 'observed', project_selected: true, current_document_selected: true, document_type: 'pcb' },
    runMode: { status: 'observed', mode: 'offline' },
    cli: { status: 'observed', connected: true, version_match: true },
    extension: { status: 'observed', complete: true, recognized: true, dashboard_callback_registered: true },
  });
}

function summarizeKernelRecovery(client) {
  return summarizeChunkedIpcCapability(kernelHostPreflight(client));
}

function createSnapshot() {
  return {
    status: 'observed',
    project: { status: 'observed', value: { uuid: 'synthetic-project' } },
    currentDocument: { status: 'observed', value: { uuid: 'synthetic-pcb', documentType: 3 } },
    board: { status: 'observed', value: { identity: { status: 'observed', value: 'synthetic-board' } } },
    statistics: {},
    details: {},
  };
}

class SyntheticKernel {
  constructor(capabilities) {
    this.capabilities = capabilities;
    this.operations = [];
    this.pendingUploads = new Map();
    this.receive = null;
    this.challenge = null;
    this.sessionKey = null;
  }

  register(receive, connected) {
    this.receive = receive;
    queueMicrotask(connected);
  }

  close() {
    this.receive = null;
    this.sessionKey = null;
    this.pendingUploads.clear();
  }

  send(data) {
    const request = JSON.parse(data);
    this.operations.push(request);
    void this.handle(request);
  }

  async respond(request, status, result) {
    const response = {
      protocol: PROTOCOL, kind: 'response', message_id: createTaskId(),
      in_reply_to: request.message_id, task_id: request.task_id, status, result, auth_mac: null,
    };
    if (this.sessionKey && request.operation !== 'session.hello') {
      response.auth_mac = await responseAuthMac(this.sessionKey, response);
    }
    this.receive?.({ data: JSON.stringify(response) });
  }

  async handle(request) {
    if (request.operation === 'session.hello') {
      this.challenge = {
        protocol: PROTOCOL, challenge_id: createTaskId(), session_id: createTaskId(),
        client_nonce: request.payload.client_nonce, server_nonce: 'synthetic-server-nonce', expires_in_ms: 60_000,
      };
      await this.respond(request, 'challenge', this.challenge);
      return;
    }
    if (request.operation === 'session.prove') {
      const message = [PROTOCOL, this.challenge.challenge_id, this.challenge.session_id,
        this.challenge.client_nonce, this.challenge.server_nonce].join('\0');
      const expected = await hmacSha256Hex(TOKEN, message);
      assert.equal(request.payload.proof, expected);
      this.sessionKey = await deriveSessionKey(TOKEN, message, expected);
      await this.respond(request, 'succeeded', {
        authenticated: true, session_id: this.challenge.session_id, protocol: PROTOCOL,
        kernel_version: 'synthetic', capabilities: this.capabilities,
      });
      return;
    }
    if (request.operation === 'health.get') {
      await this.respond(request, 'succeeded', {
        ready: true, protocol: PROTOCOL, kernel_version: 'synthetic', capabilities: this.capabilities,
      });
      return;
    }
    if (request.operation === 'task.submit') {
      await this.respond(request, 'accepted', {
        task_id: request.task_id, status: 'accepted', request_sha256: 'c'.repeat(64),
      });
      return;
    }
    if (request.operation === 'task.submit.begin') {
      this.pendingUploads.set(request.task_id, {
        target_sha256: request.target.target_sha256,
        input_bytes: request.payload.input_bytes,
        input_sha256: request.payload.input_sha256,
        received_bytes: 0,
        next_chunk_index: 0,
      });
      await this.respond(request, 'succeeded', {
        ready: true, received_bytes: 0, next_chunk_index: 0, chunk_bytes: 128 * 1_024,
      });
      return;
    }
    if (request.operation === 'task.submit.chunk') {
      const upload = this.pendingUploads.get(request.task_id);
      assert.ok(upload);
      assert.equal(request.target.target_sha256, upload.target_sha256);
      assert.equal(request.payload.chunk_index, upload.next_chunk_index);
      upload.received_bytes += Buffer.from(request.payload.chunk_base64, 'base64').length;
      upload.next_chunk_index += 1;
      await this.respond(request, 'succeeded', {
        received_bytes: upload.received_bytes, next_chunk_index: upload.next_chunk_index,
      });
      return;
    }
    if (request.operation === 'task.submit.commit') {
      const upload = this.pendingUploads.get(request.task_id);
      assert.ok(upload);
      assert.equal(request.target.target_sha256, upload.target_sha256);
      assert.equal(request.payload.input_sha256, upload.input_sha256);
      assert.equal(upload.received_bytes, upload.input_bytes);
      this.pendingUploads.delete(request.task_id);
      await this.respond(request, 'accepted', {
        task_id: request.task_id, status: 'accepted', request_sha256: 'a'.repeat(64),
      });
      return;
    }
    if (request.operation === 'task.submit.abort') {
      this.pendingUploads.delete(request.task_id);
      await this.respond(request, 'succeeded', { aborted: true });
      return;
    }
    throw new Error('synthetic_kernel_operation_unexpected');
  }
}

test('old kernel refuses oversized tasks and reconnect refreshes chunked IPC without reusing stale upload state', async () => {
  const oldKernel = new SyntheticKernel(['model.validate']);
  let activeKernel = oldKernel;
  const api = { sys_WebSocket: {
    register(_id, _uri, receive, connected) { activeKernel.register(receive, connected); },
    send(_id, data) { activeKernel.send(data); },
    close() { activeKernel.close(); },
  } };
  const client = new KernelConnection(api);
  const identity = { extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810', extensionVersion: '0.1.106', coreVersion: '0.1.0' };
  const snapshot = createSnapshot();
  let persistedTask = null;
  const tasks = new ModelValidationTasks({
    capture: async () => snapshot,
    getKernel: () => client,
    store: {
      async load() { return persistedTask; },
      async save(task) { persistedTask = structuredClone(task); },
    },
  });
  const input = { payload: 'x'.repeat(1_100_000) };

  try {
    await client.connect(TOKEN, identity);
    assert.equal(client.chunkedIpcCapabilityStatus, 'unsupported');
    assert.deepEqual(summarizeKernelRecovery(client), {
      status: 'unsupported',
      text: '不支持，大于 1 MiB 的任务将拒绝且不发送分块',
      recovery_step: 'restart_local_kernel_for_chunked_ipc',
    });
    await assert.rejects(
      tasks.submitInput(snapshot, 'model.validate', async () => input),
      error => error.code === 'chunked_submit_unavailable' &&
        error.message.includes('面板点击“断开内核”') && error.message.includes('停止内核') &&
        error.message.includes('Start-PCB-Agent.cmd kernel') && error.message.includes('不会自动重启、降级、续传或重提旧任务'),
    );
    assert.equal(tasks.active.status, 'failed');
    assert.equal(persistedTask.status, 'failed');
    const oldTaskId = tasks.active.taskId;
    const target = tasks.active.target;
    oldKernel.pendingUploads.set(oldTaskId, { target_sha256: target.target_sha256, received_bytes: 128 * 1_024 });
    assert.equal(oldKernel.operations.some(request => request.operation.startsWith('task.submit.')), false);
    assert.equal(oldKernel.pendingUploads.get(oldTaskId).received_bytes, 128 * 1_024);

    client.disconnect();
    assert.equal(client.chunkedIpcCapabilityStatus, 'unknown');
    assert.equal(summarizeKernelRecovery(client).status, 'unknown');
    assert.equal(oldKernel.pendingUploads.size, 0, 'restarting the old kernel discards connection-scoped partial input');

    const newKernel = new SyntheticKernel(['model.validate', 'transport.task_submit_chunked']);
    activeKernel = newKernel;
    await client.connect(TOKEN, identity);
    assert.equal(client.chunkedIpcCapabilityStatus, 'supported');
    assert.deepEqual(summarizeKernelRecovery(client), {
      status: 'supported', text: '已支持', recovery_step: null,
    });
    assert.equal(newKernel.pendingUploads.size, 0, 'new connection starts without stale chunks');

    const submitted = await tasks.submitInput(snapshot, 'model.validate', async () => input);
    assert.notEqual(submitted.taskId, oldTaskId, 'Manual resubmission after reconnect creates a fresh task ID.');
    assert.equal(submitted.status, 'accepted');
    assert.equal(submitted.target.target_sha256, target.target_sha256);
    assert.equal(persistedTask.taskId, submitted.taskId);
    assert.equal(newKernel.pendingUploads.size, 0);
    assert.equal(newKernel.operations.filter(request => request.operation === 'task.submit.begin').length, 1);
    assert.ok(newKernel.operations.some(request => request.operation === 'task.submit.chunk'));
    assert.equal(newKernel.operations.at(-1).operation, 'task.submit.commit');
    assert.equal(newKernel.operations.at(-1).target.target_sha256, target.target_sha256);
  } finally {
    client.disconnect();
  }
});

test('kernel health monitor clears stale connection after restart and waits for explicit reconnect', async () => {
  const oldKernel = new SyntheticKernel(['model.validate']);
  let activeKernel = oldKernel;
  let registerCount = 0;
  let resolveDisconnected;
  const disconnected = new Promise(resolve => { resolveDisconnected = resolve; });
  const states = [];
  const visibleStates = [];
  let tasks = null;
  const api = { sys_WebSocket: {
    register(_id, _uri, receive, connected) {
      registerCount += 1;
      activeKernel.register(receive, connected);
    },
    send(_id, data) { activeKernel.send(data); },
    close() { activeKernel.close(); },
  } };
  let client;
  client = new KernelConnection(api, (state, message) => {
    states.push({ state, message });
    const preflight = kernelHostPreflight(client);
    visibleStates.push({
      state, preflightStatus: preflight.status, candidateReady: preflight.candidate_ready,
      kernelCapability: summarizeChunkedIpcCapability(preflight),
      taskRecovery: taskConnectionRecoveryMessage(tasks?.active, client.connected),
    });
    if (state === 'disconnected') resolveDisconnected(message);
  }, { healthIntervalMs: 5, healthTimeoutMs: 20 });
  const identity = { extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810', extensionVersion: '0.1.106', coreVersion: '0.1.0' };

  try {
    await client.connect(TOKEN, identity);
    assert.equal(client.connected, true);
    assert.equal(client.chunkedIpcCapabilityStatus, 'unsupported');
    let persistedTask = null;
    const snapshot = createSnapshot();
    tasks = new ModelValidationTasks({
      capture: async () => snapshot, getKernel: () => client,
      store: { async load() { return persistedTask; }, async save(task) { persistedTask = structuredClone(task); } },
    });
    const submittedBeforeRestart = await tasks.submitInput(snapshot, 'model.validate', async () => ({ payload: 'small' }));
    assert.equal(submittedBeforeRestart.status, 'accepted');
    oldKernel.close();
    await Promise.race([disconnected, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('kernel_health_disconnect_timeout')), 500))]);
    assert.equal(client.connected, false);
    assert.equal(client.chunkedIpcCapabilityStatus, 'unknown');
    assert.equal(client.chunkedSubmitSupported, false);
    assert.equal(registerCount, 1, 'A failed health check never reconnects automatically.');
    assert.equal(states.at(-1).state, 'disconnected');
    assert.equal(visibleStates.at(-1).candidateReady, false, 'A stale kernel is no longer shown as runnable.');
    assert.equal(visibleStates.at(-1).kernelCapability.status, 'unknown');
    assert.match(visibleStates.at(-1).taskRecovery, /任务 .*结果尚未确认.*显式重连后先刷新同一任务状态/);
    assert.equal(tasks.active.taskId, submittedBeforeRestart.taskId, 'A disconnect does not silently replace the active task.');

    const newKernel = new SyntheticKernel(['model.validate', 'transport.task_submit_chunked']);
    activeKernel = newKernel;
    await client.connect(TOKEN, identity);
    assert.equal(registerCount, 2, 'Only the explicit user reconnect registers a new socket.');
    assert.equal(client.connected, true);
    assert.equal(client.chunkedIpcCapabilityStatus, 'supported');
    assert.equal(visibleStates.at(-1).candidateReady, true);
    assert.equal(visibleStates.at(-1).kernelCapability.status, 'supported');
    assert.equal(visibleStates.at(-1).taskRecovery, null,
      'Reconnect clears the disconnected warning but does not auto-query or resubmit the prior task.');
    assert.equal(newKernel.operations.filter(request => request.operation === 'task.submit').length, 0);
  } finally {
    client.disconnect();
  }
});

test('missing task after explicit reconnect is marked unavailable and permits only a manual fresh task', async () => {
  const snapshot = createSnapshot();
  const submittedIds = [];
  let persistedTask = null;
  let missingOldTask = false;
  const kernel = {
    connected: true,
    async submitTask(_type, _input, _target, _deadline, taskId) {
      submittedIds.push(taskId);
      return { taskId, status: 'accepted', requestSha256: 'd'.repeat(64) };
    },
    async getTaskStatus() {
      if (missingOldTask) {
        const error = new Error('task_not_found');
        error.code = 'task_not_found';
        throw error;
      }
      throw new Error('unexpected_task_status_query');
    },
  };
  const tasks = new ModelValidationTasks({
    capture: async () => snapshot, getKernel: () => kernel,
    store: { async load() { return persistedTask; }, async save(task) { persistedTask = structuredClone(task); } },
  });

  const oldTask = await tasks.submitInput(snapshot, 'model.validate', async () => ({ payload: 'small' }));
  missingOldTask = true;
  const unavailable = await tasks.refresh();
  assert.equal(unavailable.status, 'unavailable');
  assert.deepEqual(unavailable.error, { code: 'task_result_unavailable_after_reconnect' });
  assert.equal(unavailable.result, null);
  assert.equal(persistedTask.status, 'unavailable');
  assert.equal(taskConnectionRecoveryMessage(unavailable, true), null);
  assert.equal(submittedIds.length, 1, 'Finding the task missing never automatically resubmits it.');

  const freshTask = await tasks.submitInput(snapshot, 'model.validate', async () => ({ payload: 'small' }));
  assert.notEqual(freshTask.taskId, oldTask.taskId);
  assert.equal(freshTask.status, 'accepted');
  assert.equal(submittedIds.length, 2, 'Only the next explicit submit creates a new task.');
});
