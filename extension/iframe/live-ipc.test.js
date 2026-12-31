import { captureSnapshot } from '../capture-fixture.js';
import { ModelValidationTasks, isFinishedTask } from './tasks.js';
import assert from 'node:assert/strict';
import { createServer as createTcpServer, connect as connectTcp } from 'node:net';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { KernelConnection, createTaskId } from './ipc.js';

const projectRoot = path.resolve('..');
const origin = 'https://pcb-agent-loopback-test.invalid';
const pythonServer = `
import asyncio, json
from pcb_agent.ipc.service import KernelServer

async def main():
    server = KernelServer(allowed_origins=[${JSON.stringify(origin)}], port=0)
    await server.start()
    print(json.dumps({"port": server.bound_port, "token": server.pairing_token}), flush=True)
    try:
        await asyncio.Future()
    finally:
        await server.close()

asyncio.run(main())
`;

const pythonRunnerServer = [
  'import json, os, sys',
  'from pcb_agent.ipc import service',
  'from pcb_agent.ipc.launcher import KernelRunner',
  'service._read_eda_status = lambda: {"status": "unavailable", "reason": "synthetic_no_eda", "project_selected": False, "eda_access": False, "design_writes": 0}',
  'runner = KernelRunner("https://pcb-agent-loopback-test.invalid", port=int(os.environ.get("PCB_AGENT_TEST_PORT", "0")))',
  'runner.start()',
  'try:',
  '    event, result = runner.events.get(timeout=8)',
  'except Exception:',
  '    print(json.dumps({"status": "failed", "code": "runner_ready_timeout"}), flush=True)',
  '    sys.exit(2)',
  'if event != "ready":',
  '    print(json.dumps({"status": "failed", "code": result}), flush=True)',
  '    sys.exit(2)',
  'port, token = result',
  'print(json.dumps({"status": "ready", "port": port, "token": token}), flush=True)',
  'command = sys.stdin.readline().strip()',
  'if command != "stop":',
  '    runner.stop()',
  '    runner.thread.join(timeout=5)',
  '    print(json.dumps({"status": "failed", "code": "stop_command_missing"}), flush=True)',
  '    sys.exit(3)',
  'runner.stop()',
  'runner.thread.join(timeout=5)',
  'try:',
  '    event, _ = runner.events.get(timeout=1)',
  'except Exception:',
  '    event = "missing"',
  'stopped = event == "stopped" and not runner.thread.is_alive()',
  'print(json.dumps({"status": "stopped" if stopped else "failed", "thread_alive": runner.thread.is_alive()}), flush=True)',
  'sys.exit(0 if stopped else 4)',
].join(String.fromCharCode(10));

function findPython() {
  const candidates = [
    path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
    path.join(projectRoot, '.venv', 'bin', 'python'),
    path.join(projectRoot, 'local', 'windows-build-venv', 'Scripts', 'python.exe'),
    process.env.PYTHON,
    process.platform === 'win32' ? 'python' : 'python3',
  ].filter(Boolean);
  return candidates.find(candidate => candidate.includes(path.sep) ? existsSync(candidate) : true);
}

function readReadyLine(child) {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(() => reject(new Error('python_kernel_start_timeout')), 10_000);
    lines.once('line', line => {
      clearTimeout(timer);
      lines.close();
      try { resolve(JSON.parse(line)); } catch { reject(new Error('python_kernel_start_response_invalid')); }
    });
    child.once('error', () => {
      clearTimeout(timer);
      reject(new Error('python_kernel_process_start_failed'));
    });
    child.once('exit', code => {
      if (!lines.closed) {
        clearTimeout(timer);
        reject(new Error(`python_kernel_exited_before_ready:${code}`));
      }
    });
  });
}

function waitForChildExit(child, timeoutMs = 5_000) {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('python_kernel_stop_timeout')), timeoutMs);
    child.once('exit', code => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function portRejectsLoopbackConnect(port) {
  return new Promise(resolve => {
    const socket = connectTcp(port, '127.0.0.1');
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 1_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(false);
    });
    socket.once('error', error => {
      clearTimeout(timer);
      resolve(error.code === 'ECONNREFUSED');
    });
  });
}

function originRewritingProxy(targetPort) {
  // Node's WebSocket client uses Origin: null; rewrite only for this harness.
  // This verifies the real service/protocol, not the EDA host's Origin behavior.
  const server = createTcpServer(client => {
    const upstream = connectTcp(targetPort, '127.0.0.1');
    let header = Buffer.alloc(0);
    let upgraded = false;
    const forward = chunk => {
      if (upgraded) {
        upstream.write(chunk);
        return;
      }
      header = Buffer.concat([header, chunk]);
      const end = header.indexOf('\r\n\r\n');
      if (end < 0) return;
      let request = header.subarray(0, end).toString('latin1');
      if (/^origin:/im.test(request)) {
        request = request.replace(/^origin:.*$/im, `Origin: ${origin}`);
      } else {
        request += `\r\nOrigin: ${origin}`;
      }
      upstream.write(Buffer.concat([Buffer.from(`${request}\r\n\r\n`, 'latin1'), header.subarray(end + 4)]));
      upgraded = true;
      client.off('data', forward);
      client.pipe(upstream);
      upstream.pipe(client);
    };
    client.on('data', forward);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  return server;
}

test('kernel probe verifies one unauthenticated challenge without submitting credentials', async () => {
  const python = findPython();
  assert.ok(python, 'Python 3 with project dependencies must be available.');
  const child = spawn(python, ['-u', '-c', pythonServer], {
    cwd: projectRoot,
    env: { ...process.env, PYTHONPATH: [path.join(projectRoot, 'src'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let proxy;
  let socket;
  let client;
  const sentMessages = [];
  const states = [];
  try {
    const ready = await readReadyLine(child);
    proxy = originRewritingProxy(ready.port);
    await new Promise((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', resolve);
    });
    const api = { sys_WebSocket: {
      register(_id, _uri, messageHandler, connectedHandler) {
        socket = new WebSocket('ws://127.0.0.1:' + proxy.address().port + '/');
        socket.addEventListener('message', messageHandler);
        socket.addEventListener('open', connectedHandler, { once: true });
      },
      send(_id, data) { sentMessages.push(data); socket.send(data); },
      close(_id, code, reason) { socket?.close(code, reason); },
    } };
    client = new KernelConnection(api, state => states.push(state));
    const result = await client.probe({
      extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810',
      extensionVersion: '0.1.96',
      coreVersion: '0.1.0',
    });
    assert.deepEqual(result, { reachable: true, authenticated: false, protocol: 'pcb-agent-ipc/1' });
    assert.deepEqual(sentMessages.map(message => JSON.parse(message).operation), ['session.hello']);
    assert.equal(sentMessages.join('').includes(ready.token), false);
    assert.equal(client.connected, false);
    assert.deepEqual(states, ['connecting', 'disconnected']);
  } finally {
    client?.disconnect();
    socket?.close();
    proxy?.closeAllConnections?.();
    if (proxy?.listening) await new Promise(resolve => proxy.close(resolve));
    if (child.exitCode === null && !child.killed) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exited;
    }
  }
});

test('KernelRunner lifecycle reports startup failure, serves read-only rules/status, and stops cleanly', async () => {
  const entry = readFileSync(path.join(projectRoot, 'Start-PCB-Agent.cmd'), 'utf8');
  const launcherScript = readFileSync(path.join(projectRoot, 'tools', 'start-kernel.ps1'), 'utf8');
  assert.match(entry, /if \/i "%~1"=="kernel" goto kernel/i);
  assert.match(entry, /powershell\.exe -NoProfile -File "%~dp0tools\\start-kernel\.ps1"/i);
  assert.match(launcherScript, /\[DateTime\]::UtcNow\.AddSeconds\(10\)/);

  const python = findPython();
  assert.ok(python, 'Python 3 with project dependencies must be available.');
  const baseEnv = {
    ...process.env,
    PYTHONPATH: [path.join(projectRoot, 'src'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
  };

  const occupiedPort = createTcpServer();
  await new Promise((resolve, reject) => {
    occupiedPort.once('error', reject);
    occupiedPort.listen(0, '127.0.0.1', resolve);
  });
  const failedChild = spawn(python, ['-u', '-c', pythonRunnerServer], {
    cwd: projectRoot,
    env: { ...baseEnv, PCB_AGENT_TEST_PORT: String(occupiedPort.address().port) },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    const startupFailure = await readReadyLine(failedChild);
    assert.deepEqual(startupFailure, { status: 'failed', code: 'service_port_unavailable' },
      'A busy loopback port must never be reported as a ready EDA host.');
    assert.equal(await waitForChildExit(failedChild), 2);
  } finally {
    if (failedChild.exitCode === null) {
      failedChild.kill();
      await waitForChildExit(failedChild).catch(() => {});
    }
    occupiedPort.closeAllConnections?.();
    await new Promise(resolve => occupiedPort.close(resolve));
  }

  const child = spawn(python, ['-u', '-c', pythonRunnerServer], {
    cwd: projectRoot, env: baseEnv, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let proxy;
  let socket;
  let client;
  let orderlyStopRequested = false;
  let servicePort = null;
  try {
    const ready = await readReadyLine(child);
    assert.equal(ready.status, 'ready');
    assert.ok(Number.isInteger(ready.port) && ready.port > 0);
    servicePort = ready.port;
    proxy = originRewritingProxy(ready.port);
    await new Promise((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', resolve);
    });
    const sentMessages = [];
    let syntheticDesignWrites = 0;
    const api = {
      sys_WebSocket: {
        register(_id, _uri, messageHandler, connectedHandler) {
          socket = new WebSocket('ws://127.0.0.1:' + proxy.address().port + '/');
          socket.addEventListener('message', messageHandler);
          socket.addEventListener('open', connectedHandler, { once: true });
        },
        send(_id, data) { sentMessages.push(JSON.parse(data)); socket.send(data); },
        close(_id, code, reason) { socket?.close(code, reason); },
      },
      pcb_PrimitiveTrack: { create() { syntheticDesignWrites += 1; } },
    };
    client = new KernelConnection(api);
    const health = await client.connect(ready.token, {
      extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810',
      extensionVersion: '0.1.105', coreVersion: '0.1.0',
    });
    assert.equal(health.ready, true);
    const cliStatus = await client.getEdaStatus();
    assert.equal(cliStatus.status, 'succeeded');
    assert.deepEqual(cliStatus.result, {
      status: 'unavailable', reason: 'synthetic_no_eda', project_selected: false,
      eda_access: false, design_writes: 0,
    }, 'Synthetic service status must not masquerade as an EDA host connection.');

    const snapshot = captureSnapshot('pcb');
    const observed = value => ({ status: 'observed', value, reason: null });
    snapshot.details.boardInventory = observed([{
      ordinal: 1, name: observed('Synthetic Board'), parentProjectUuid: observed('project-1'),
      schematicUuid: observed('schematic-1'), schematicPageCount: observed(1),
      schematicPageUuids: observed(['schematic-page-1']), pcbUuid: observed('pcb-1'),
      current: observed(true),
    }]);
    Object.assign(snapshot.details.components[0], {
      libraryComponentLibraryUuid: observed('device-library'), libraryComponentUuid: observed('device-1'),
      footprintLibraryUuid: observed('footprint-library'), footprintUuid: observed('footprint-1'),
    });
    const numericRule = value => ({
      status: 'observed',
      value: { value, unit: 'mm', sources: ['synthetic-kernel-lifecycle'],
        conversion: 'explicit_or_internal_unit_normalized' },
      evidence_refs: [], limitation_codes: [],
    });
    snapshot.statistics.routingRuleFacts = observed({
      trace_width_mm: numericRule('0.2'), clearance_mm: numericRule('0.25'),
      via_diameter_mm: numericRule('0.6'), via_clearance_mm: numericRule('0.3'),
      via_drill_mm: numericRule('0.25'), edge_clearance_mm: numericRule('0.45'),
    });
    const submitted = [];
    const realSubmitTask = client.submitTask.bind(client);
    client.submitTask = async (...args) => { submitted.push(args); return realSubmitTask(...args); };
    const tasks = new ModelValidationTasks({
      capture: async () => snapshot, getKernel: () => client,
      store: { load: async () => null, save: async () => {} },
    });
    const task = await tasks.submit(snapshot);
    assert.equal(submitted[0][0], 'model.validate');
    const constraints = submitted[0][1].project.boards[0].constraints;
    const expectedRules = {
      'captured:trace_width_mm': '0.2', 'captured:clearance_mm': '0.25',
      'captured:via_diameter_mm': '0.6', 'captured:via_clearance_mm': '0.3',
      'captured:via_drill_mm': '0.25', 'captured:edge_clearance_mm': '0.45',
    };
    for (const [constraintId, value] of Object.entries(expectedRules)) {
      assert.equal(constraints.find(row => row.constraint_id === constraintId)?.value?.value?.value, value, constraintId);
    }
    const deadline = Date.now() + 5_000;
    do {
      await tasks.refresh();
      if (isFinishedTask(task.status)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    assert.equal(task.status, 'succeeded', task.error?.code);
    assert.equal(task.result.valid, true);
    assert.equal(task.result.identity_sha256_revalidated, false);
    assert.equal(syntheticDesignWrites, 0);
    const oversizedTaskId = createTaskId();
    const oversizedSubmission = await realSubmitTask(
      'model.validate', { payload: '板'.repeat(400_000) }, submitted[0][2], 30_000, oversizedTaskId,
    );
    assert.equal(oversizedSubmission.taskId, oversizedTaskId);
    assert.ok(['accepted', 'running', 'failed', 'succeeded'].includes(oversizedSubmission.status));
    assert.equal(syntheticDesignWrites, 0);
    for (const operation of [
      'session.hello', 'session.prove', 'health.get', 'eda.status.get', 'task.submit',
      'task.submit.begin', 'task.submit.chunk', 'task.submit.commit',
    ]) {
      assert.ok(sentMessages.some(message => message.operation === operation), operation);
    }
    assert.ok(sentMessages.filter(message => message.operation === 'task.submit.chunk').length > 1);

    client.disconnect();
    child.stdin.write('stop\n');
    orderlyStopRequested = true;
    assert.equal(await waitForChildExit(child), 0);
    assert.equal(await portRejectsLoopbackConnect(servicePort), true,
      'The KernelRunner-owned listener must be closed after orderly stop.');
  } finally {
    client?.disconnect();
    socket?.close();
    proxy?.closeAllConnections?.();
    if (proxy?.listening) await new Promise(resolve => proxy.close(resolve));
    if (child.exitCode === null) {
      if (!orderlyStopRequested) child.stdin.write('stop\n');
      try { await waitForChildExit(child); }
      catch {
        child.kill();
        await waitForChildExit(child).catch(() => {});
      }
    }
  }
});

test('JavaScript IPC client authenticates against the running Python kernel over loopback WebSocket', async () => {
  const python = findPython();
  assert.ok(python, 'Python 3 with project dependencies must be available.');
  const child = spawn(python, ['-u', '-c', pythonServer], {
    cwd: projectRoot,
    env: { ...process.env, PYTHONPATH: [path.join(projectRoot, 'src'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let proxy;
  let socket;
  try {
    const ready = await readReadyLine(child);
    assert.ok(Number.isInteger(ready.port) && ready.port > 0);
    assert.equal(typeof ready.token, 'string');
    proxy = originRewritingProxy(ready.port);
    await new Promise((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', resolve);
    });

    const api = { sys_WebSocket: {
      register(_id, _uri, messageHandler, connectedHandler) {
        socket = new WebSocket(`ws://127.0.0.1:${proxy.address().port}/`);
        socket.addEventListener('message', messageHandler);
        socket.addEventListener('open', connectedHandler, { once: true });
      },
      send(_id, data) { socket.send(data); },
      close(_id, code, reason) { socket?.close(code, reason); },
    } };
    const client = new KernelConnection(api);
    const health = await client.connect(ready.token, {
      extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810',
      extensionVersion: '0.1.1',
      coreVersion: '0.1.0',
    });
    assert.equal(health.ready, true);
    assert.equal(health.protocol, 'pcb-agent-ipc/1');
    assert.deepEqual(health.capabilities, ['bom.cost.optimize', 'design.autoplan', 'geometry.evaluate', 'manufacturing.cost.compare', 'model.validate', 'routing.freerouting.candidate', 'routing.ir.plan', 'routing.ir.retry', 'transport.task_submit_chunked']);
    assert.equal(client.connected, true);
    const fixture = captureSnapshot('pcb');
    fixture.details.boardInventory = {
      status: 'observed', reason: null, value: [{
        ordinal: 1,
        name: { status: 'observed', value: 'Board 1', reason: null },
        parentProjectUuid: { status: 'observed', value: 'project-1', reason: null },
        schematicUuid: { status: 'observed', value: 'schematic-document-1', reason: null },
        schematicPageCount: { status: 'observed', value: 1, reason: null },
        schematicPageUuids: { status: 'observed', value: ['schematic-page-1'], reason: null },
        pcbUuid: { status: 'observed', value: 'pcb-document-1', reason: null },
        current: { status: 'observed', value: true, reason: null },
      }],
    };
    const schematic = captureSnapshot('schematic');
    schematic.details.boardInventory = fixture.details.boardInventory;
    const observed = value => ({ status: 'observed', value, reason: null });
    Object.assign(fixture.details.components[0], {
      libraryComponentLibraryUuid: observed('device-library'), libraryComponentUuid: observed('device-1'),
      footprintLibraryUuid: observed('footprint-library'), footprintUuid: observed('footprint-1'),
    });
    for (const [snapshot, keys] of [[fixture, ['components', 'physical_pads', 'nets']], [schematic, ['logical_pins']]]) {
      const tasks = new ModelValidationTasks({
        capture: async () => snapshot, getKernel: () => client,
        store: { load: async () => null, save: async () => {} },
      });
      const task = await tasks.submit(snapshot);
      assert.equal(task.target.documents[0].source_sha256, null);
      const deadline = Date.now() + 5000;
      do {
        await tasks.refresh();
        if (isFinishedTask(task.status)) break;
        await new Promise(resolve => setTimeout(resolve, 30));
      } while (Date.now() < deadline);
      assert.equal(task.status, 'succeeded', `${task.target.documents[0].kind}: ${task.error?.code}`);
      assert.equal(task.result.valid, true);
      assert.equal(task.result.input_target_claims_matched, true);
      assert.equal(task.result.identity_sha256_revalidated, false);
      for (const key of keys) assert.equal(task.result.inventory[key].observed, 1, key);
    }

    const geometryTasks = new ModelValidationTasks({
      capture: async () => fixture, getKernel: () => client,
      store: { load: async () => null, save: async () => {} },
    });
    const geometryInput = JSON.parse(readFileSync(path.join(projectRoot, 'examples', 'geometry-area.json'), 'utf8'));
    const geometryTask = await geometryTasks.submitInput(fixture, 'geometry.evaluate', async (_fresh, target) => ({
      ...geometryInput, context: { ...geometryInput.context, board_id: target.board.native_id },
    }));
    const geometryDeadline = Date.now() + 5000;
    do {
      await geometryTasks.refresh();
      if (isFinishedTask(geometryTask.status)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < geometryDeadline);
    assert.equal(geometryTask.status, 'succeeded', geometryTask.error?.code);
    assert.equal(geometryTask.result.area, '96');
    assert.equal(geometryTask.result.area_unit, 'mm^2');

    const costTasks = new ModelValidationTasks({
      capture: async () => schematic, getKernel: () => client,
      store: { load: async () => null, save: async () => {} },
    });
    const costInput = {
      order_quantity: 10, currency: 'CNY', budget: { currency: 'CNY', amount: '2.00' },
      lines: [{ reference: 'R1', original_part_number: 'R-ORIGINAL', quantity_per_board: 1,
        package: '0402', candidates: [
          { part_number: 'R-ORIGINAL', package: '0402', electrical_compatible: true,
            package_compatible: true, temperature_ok: true, power_ok: true, manufacturing_ok: true,
            price: { status: 'observed', currency: 'CNY', quantity: 1, unit_price: '0.20',
              source: 'https://parts.example/original', updated_at: '2026-12-13T00:00:00Z' } },
          { part_number: 'R-ECONOMIC', package: '0402', electrical_compatible: true,
            package_compatible: true, temperature_ok: true, power_ok: true, manufacturing_ok: true,
            stock_quantity: 100, lead_time_days: 2,
            price: { status: 'observed', currency: 'CNY', quantity: 1, unit_price: '0.05',
              source: 'https://parts.example/economic', updated_at: '2026-12-13T00:00:00Z' } },
        ] }],
    };
    const costTask = await costTasks.submitInput(schematic, 'bom.cost.optimize', async () => costInput);
    assert.equal(costTask.target.documents[0].kind, 'schematic');
    const costDeadline = Date.now() + 5000;
    do {
      await costTasks.refresh();
      if (isFinishedTask(costTask.status)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < costDeadline);
    assert.equal(costTask.status, 'succeeded', costTask.error?.code);
    assert.equal(costTask.result.original.total_cost.total, '2.00');
    assert.equal(costTask.result.economic.total_cost.total, '0.50');
    assert.equal(costTask.result.economic.items[0].selected_part_number, 'R-ECONOMIC');
    assert.equal(costTask.result.economic.items[0].cost.source, 'https://parts.example/economic');
    assert.equal(costTask.result.economic.items[0].requires_user_confirmation, true);

    const quote = {
      status: 'observed', currency: 'CNY', source: 'user-entered quote',
      updated_at: '2026-12-01T00:00:00Z', valid_until: '2026-12-31T23:59:59Z',
      applicability: { layer_count: 4, thickness_mm: '1.6', surface_finish: 'ENIG',
        max_width_mm: '80', max_height_mm: '60', max_area_mm2: '4000' },
      tiers: [{ quantity_break: 1, unit_price: '10.00' }],
    };
    const manufacturingInput = {
      order_quantity: 6, as_of: '2026-12-14T12:00:00Z',
      scenarios: [
        { name: 'baseline', board: { width_mm: '50', height_mm: '30', area_mm2: '1500',
          layer_count: 4, thickness_mm: '1.6', surface_finish: 'ENIG' }, fabrication_quote: quote },
        { name: 'quote-pending', board: { width_mm: '40', height_mm: '30', area_mm2: '1200',
          layer_count: 4, thickness_mm: '1.6', surface_finish: 'ENIG' },
        fabrication_quote: { status: 'unknown', reason: 'quote_pending' } },
      ],
    };
    const manufacturingTasks = new ModelValidationTasks({
      capture: async () => fixture, getKernel: () => client,
      store: { load: async () => null, save: async () => {} },
    });
    const manufacturingTask = await manufacturingTasks.submitInput(fixture, 'manufacturing.cost.compare',
      async (fresh, target) => {
        assert.equal(fresh.currentDocument.value.documentType, 3);
        assert.equal(target.documents[0].kind, 'pcb');
        return manufacturingInput;
      });
    const manufacturingDeadline = Date.now() + 5000;
    do {
      await manufacturingTasks.refresh();
      if (isFinishedTask(manufacturingTask.status)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < manufacturingDeadline);
    assert.equal(manufacturingTask.status, 'succeeded', manufacturingTask.error?.code);
    assert.equal(manufacturingTask.result.scenarios[0].total, '60.00');
    assert.equal(manufacturingTask.result.scenarios[1].status, 'unknown');
    assert.equal(manufacturingTask.result.scenarios[1].reason, 'quote_pending');
    assert.equal(manufacturingTask.result.differences_vs_baseline['quote-pending'].status, 'unknown');
    assert.equal(manufacturingTask.target.documents[0].kind, 'pcb');

    const designTasks = new ModelValidationTasks({
      capture: async () => fixture, getKernel: () => client,
      store: { load: async () => null, save: async () => {} },
    });
    const designInput = JSON.parse(readFileSync(path.join(projectRoot, 'examples', 'autodesign.synthetic.json'), 'utf8'));
    const designTask = await designTasks.submitInput(fixture, 'design.autoplan', async (_fresh, target) => {
      designInput.placement.board.board_id = target.board.native_id;
      return designInput;
    });
    const designDeadline = Date.now() + 10_000;
    do {
      await designTasks.refresh();
      if (isFinishedTask(designTask.status)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < designDeadline);
    assert.equal(designTask.status, 'succeeded', designTask.error?.code);
    assert.equal(designTask.result.status, 'candidate');
    assert.equal(designTask.result.chosen.routing_status, 'routed');
    assert.equal(designTask.result.chosen.independent_verification_status, 'pass');
    assert.equal(designTask.result.selected.routing.routes.length, 2);
    assert.equal(designTask.result.design_writes, 0);
    const mismatchedInput = JSON.parse(JSON.stringify(designInput));
    mismatchedInput.placement.board.board_id = 'different-board-claim';
    const mismatchedTasks = new ModelValidationTasks({
      capture: async () => fixture, getKernel: () => client,
      store: { load: async () => null, save: async () => {} },
    });
    const mismatchedTask = await mismatchedTasks.submitInput(fixture, 'design.autoplan', async () => mismatchedInput);
    const mismatchDeadline = Date.now() + 5000;
    do {
      await mismatchedTasks.refresh();
      if (isFinishedTask(mismatchedTask.status)) break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < mismatchDeadline);
    assert.equal(mismatchedTask.status, 'failed');
    assert.equal(mismatchedTask.error.code, 'target_mismatch');
    client.disconnect();
  } finally {
    socket?.close();
    proxy?.closeAllConnections?.();
    if (proxy?.listening) await new Promise(resolve => proxy.close(resolve));
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await exited;
  }
});
