import { captureSnapshot } from '../capture-fixture.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { captureCurrentScope } from './capture.js';
import {
  canonicalJson,
  KernelConnection,
  deriveSessionKey,
  hmacSha256Hex,
  requestAuthMac,
  responseAuthMac,
  sha256Hex,
  targetForSnapshot,
  validateTaskStatus,
} from './ipc.js';
import { buildCapturePcbIrV1 } from './pcb-ir.js';
import { buildCandidateReviewAudit, buildDesignApplyPlan, serializeDesignApplyPlanDryRun } from './design-apply.js';
import { createStorageModelTaskStore, ModelValidationTasks } from './tasks.js';

const projectRoot = path.resolve('..');
const authVectors = JSON.parse(readFileSync(path.join(projectRoot, 'tests/fixtures/ipc-auth-vectors.json'), 'utf8'));
const evidence = (value, reason = 'not_observed') => value === undefined
  ? { status: 'unknown', reason }
  : { status: 'observed', value, reason: null };
const observed = value => ({ status: 'observed', value, reason: null });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function schematicCaptureApi(differentialPairClass) {
  const pinInfo = { number: '1', net: 'VCC' };
  if (differentialPairClass !== undefined) pinInfo.pinDifferentialPairClass = differentialPairClass;
  const netlist = new TextEncoder().encode(JSON.stringify({
    projectId: 'project',
    components: { component: {
      props: { 'Unique ID': 'unique-component-1' },
      pinInfoMap: { 1: pinInfo },
    } },
  }));
  const buffer = netlist.buffer.slice(netlist.byteOffset, netlist.byteOffset + netlist.byteLength);
  return {
    dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'project', name: 'test', friendlyName: 'Test' }) },
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({
      uuid: 'page-1', documentType: 1, parentProjectUuid: 'project',
    }) },
    dmt_Board: { getAllBoardsInfo: async () => [{
      name: 'Board', parentProjectUuid: 'project', pcb: { uuid: 'pcb' },
      schematic: { uuid: 'sch', page: [{ uuid: 'page-1' }] },
    }] },
    sch_PrimitiveComponent: { getAll: async () => [{
      getState_PrimitiveId: () => 'schematic-component-1',
      getState_Designator: () => 'U1',
      getState_UniqueId: () => 'unique-component-1',
      getAllPins: async () => [{
        getState_PrimitiveId: () => 'pin-1',
        getState_PinNumber: () => '1',
        getState_PinName: () => 'VCC',
        getState_NoConnected: () => false,
      }],
    }] },
    sch_ManufactureData: { getNetlistFile: async () => ({
      size: netlist.byteLength, arrayBuffer: async () => buffer,
    }) },
  };
}

function expectedEvidenceReference(target, fieldPath) {
  const document = target.documents[0];
  return {
    artifact_sha256: document.capture_sha256,
    adapter_id: 'lceda',
    editor_version: 'unknown',
    capture_id: `api-capture-${document.capture_sha256.slice(0, 24)}`,
    native_document: { adapter_id: 'lceda', document_type: document.kind, native_id: document.native_id },
    field_path: fieldPath,
    native_object_id: null,
  };
}

function pythonExecutable() {
  const candidates = [
    path.join(projectRoot, '.venv', 'Scripts', 'python.exe'),
    path.join(projectRoot, '.venv', 'bin', 'python'),
  ];
  return candidates.find(existsSync) || process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function runPythonIrValidator(ir, validate = true) {
  const python = pythonExecutable();
  const script = [
    'import json,sys',
    'from pcb_agent.core.pcb_ir_v1 import decode_ir, validate_ir',
    `model=decode_ir(sys.stdin.read(),validate=${validate ? 'True' : 'False'})`,
    'diagnostics=validate_ir(model)',
    'print(json.dumps([{"level":d.level.value,"code":d.code} for d in diagnostics]))',
  ].join('\n');
  return spawnSync(python, ['-c', script], { cwd: projectRoot, input: JSON.stringify(ir), encoding: 'utf8', timeout: 30_000 });
}

function runPythonRoutingConstraintExtraction(ir) {
  const script = [
    'import json,sys',
    'from pcb_agent.core.pcb_ir_v1 import decode_ir',
    'from pcb_agent.core.design_constraints import extract_design_constraints',
    'board=decode_ir(sys.stdin.read()).project.boards[0]',
    'report=extract_design_constraints(board)',
    'print(json.dumps({"via_clearance_mm":report.routing["via_clearance_mm"].as_dict(),"via_drill_mm":report.routing["via_drill_mm"].as_dict(),"edge_clearance_mm":report.placement["edge_clearance_mm"].as_dict()}))',
  ].join('\n');
  return spawnSync(pythonExecutable(), ['-c', script], {
    cwd: projectRoot, input: JSON.stringify(ir), encoding: 'utf8', timeout: 30_000,
  });
}

function runPythonAutodesignFromCapturedRules(input) {
  const script = [
    'import json,sys',
    'from tests.test_autodesign_from_ir import ir_board_and_rules,observed,q',
    'from pcb_agent.core.autodesign_from_ir import AutodesignIrError,build_autodesign_problem',
    'from pcb_agent.core.autodesign import run_autodesign',
    'request=json.load(sys.stdin)',
    'board,rules=ir_board_and_rules()',
    'rules.pop("trace_width_mm",None)',
    'for key,value in request["rules"].items(): rules[key]=observed(q(value),"/statistics/routingRuleFacts/"+key)',
    'try:',
    ' problem=build_autodesign_problem(board,rules,"0.25")',
    ' result=run_autodesign(problem)',
    ' coverage=request["constraint_coverage"]',
    ' result["constraint_coverage"]={"status":coverage["status"],"expected":coverage["expected"],"observed":coverage["observed"],"omitted_reason":coverage.get("omitted_reason")}',
    ' print(json.dumps(result,separators=(",",":")))',
    'except AutodesignIrError as error:',
    ' print(json.dumps({"error":error.code},separators=(",",":")))',
  ].join('\n');
  return spawnSync(pythonExecutable(), ['-c', script], { cwd: projectRoot, input: JSON.stringify(input),
    encoding: 'utf8', timeout: 30_000 });
}

test('browser WebCrypto matches the Python pairing, request and response fixed vectors', async () => {
  const fields = authVectors.challenge_fields;
  const proofMessage = fields.join('\0');
  assert.equal(Buffer.from(proofMessage, 'utf8').toString('hex'), authVectors.proof_message_hex);
  assert.equal(await hmacSha256Hex(authVectors.pairing_token, proofMessage), authVectors.proof_hex);
  const sessionKey = await deriveSessionKey(authVectors.pairing_token, proofMessage, authVectors.proof_hex);
  const request = authVectors.auth_request;
  assert.equal(canonicalJson(Object.fromEntries(Object.entries(request).filter(([key]) => key !== 'auth_mac'))), authVectors.auth_request_canonical_utf8);
  assert.equal(await requestAuthMac(sessionKey, request), authVectors.auth_mac_hex);

  const response = {
    protocol: 'pcb-agent-ipc/1', kind: 'response',
    message_id: '00000000-0000-0000-0000-000000000004',
    in_reply_to: request.message_id, task_id: null, status: 'succeeded',
    result: { ready: true, protocol: 'pcb-agent-ipc/1', kernel_version: '0.1.0', capabilities: ['model.validate'] },
    auth_mac: null,
  };
  assert.equal(await responseAuthMac(sessionKey, response), '7d19db19f8ec635c13a448cd46c75f0c3b7fc61fd67c823de6345c9bbb506494');
});

test('the extension task allowlist exposes only target-bound model and geometry calculations', async () => {
  const client = new KernelConnection({ sys_WebSocket: { close() {} } });
  client.connected = true;
  client.sessionKey = new Uint8Array(32);
  const target = await targetForSnapshot(captureSnapshot('pcb'));
  const sent = [];
  client.sendRequest = async (operation, payload, _timeout, options) => {
    sent.push({ operation, payload, options });
    return { status: 'accepted', result: { task_id: options.taskId, status: 'accepted', request_sha256: 'a'.repeat(64) } };
  };
  const accepted = await client.submitTask('geometry.evaluate', { operation: 'relation' }, target);
  assert.equal(accepted.status, 'accepted');
  assert.equal(sent[0].operation, 'task.submit');
  assert.equal(sent[0].payload.task_type, 'geometry.evaluate');
  for (const unsupported of ['g0.compare']) {
    await assert.rejects(client.submitTask(unsupported, {}, target), /白名单/);
  }
});

test('oversized captures fail before signing or sending while the compatible IPC path still works', async () => {
  const sent = [];
  let designWrites = 0;
  let markSent;
  const sentOnce = new Promise(resolve => { markSent = resolve; });
  const client = new KernelConnection({ sys_WebSocket: {
    send(_id, value) { sent.push(value); markSent(); },
    close() {},
  }, pcb_PrimitiveTrack: { create() { designWrites += 1; } } });
  client.connected = true;
  await assert.rejects(client.sendRequest('task.submit', { captured_ir: 'x'.repeat(1_048_576) }), error =>
    error?.code === 'message_too_large' && /任务未发送，EDA 未修改/.test(error.message));
  assert.equal(sent.length, 0, 'Oversized input must not be transmitted.');
  assert.equal(client.pending.size, 0, 'A rejected local preflight must not create a pending network request.');
  assert.equal(designWrites, 0, 'The read-only IPC path must not call a native design-write API.');

  client.sessionKey = await deriveSessionKey(
    authVectors.pairing_token, authVectors.challenge_fields.join('\0'), authVectors.proof_hex);
  const responsePromise = client.sendRequest('health.get', {});
  await sentOnce;
  assert.equal(sent.length, 1, 'A compatible small request must reach the loopback transport.');
  const request = JSON.parse(sent[0]);
  assert.equal(request.auth_mac, await requestAuthMac(client.sessionKey, request),
    'The normal path signs only after the size preflight.');
  const response = {
    protocol: 'pcb-agent-ipc/1', kind: 'response',
    message_id: '00000000-0000-0000-0000-000000000123',
    in_reply_to: request.message_id, task_id: null, status: 'succeeded',
    result: { ready: true }, auth_mac: null,
  };
  response.auth_mac = await responseAuthMac(client.sessionKey, response);
  client.receiveMessage({ data: JSON.stringify(response) });
  assert.equal((await responsePromise).status, 'succeeded');
  assert.equal(designWrites, 0);
});

test('PCB-IR keeps confirmed Board relations separate from unread Board engineering data', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.boardInventory = observed([
    { ordinal: 1, name: observed('Board A'), parentProjectUuid: observed('project-1'),
      schematicUuid: observed('schematic-1'), schematicPageCount: observed(2),
      schematicPageUuids: observed(['page-1', 'page-2']), pcbUuid: observed('pcb-1'),
      current: observed(true) },
    { ordinal: 2, name: observed('Board B'), parentProjectUuid: observed('project-1'),
      schematicUuid: observed('schematic-2'), schematicPageCount: observed(1),
      schematicPageUuids: unknown('schematic_page_identity_inventory_incomplete'),
      pcbUuid: unknown('board_pcb_identity_not_observed'),
      current: unknown('board_document_association_incomplete') },
    { ordinal: 3, name: observed('Foreign Board'), parentProjectUuid: observed('another-project'),
      schematicUuid: observed('foreign-schematic'), schematicPageCount: observed(1),
      schematicPageUuids: observed(['foreign-page']), pcbUuid: observed('foreign-pcb'),
      current: observed(false) },
    { ordinal: 4, name: observed('Unknown owner'), parentProjectUuid: unknown('board_project_identity_not_observed'),
      schematicUuid: unknown('board_schematic_identity_not_observed'), schematicPageCount: observed(0),
      schematicPageUuids: observed([]),
      pcbUuid: unknown('board_pcb_identity_not_observed'), current: unknown('board_document_association_incomplete') },
  ]);
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  assert.equal(ir.project.boards.length, 1, 'Only the Board with captured engineering facts is a Board record.');
  assert.deepEqual(ir.project.board_relations.map(relation => relation.name.value), ['Board A', 'Board B']);
  assert.equal(ir.project.board_relations[0].current_focus.value, true);
  assert.deepEqual(ir.project.board_relations[0].schematic_page_uuids.value, ['page-1', 'page-2']);
  assert.equal(ir.project.board_relations[1].pcb_document.status, 'unknown');
  assert.equal(ir.project.board_relations[1].schematic_page_uuids.limitation_codes[0],
    'schematic_page_identity_inventory_incomplete');
  assert.equal(ir.project.coverage.board_relations.observed, 2);
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);
});

test('canonical JSON sorts non-BMP keys by ECMAScript UTF-16 code units', async () => {
  const supplementary = String.fromCodePoint(0x10000);
  const privateUse = String.fromCodePoint(0xe000);
  const value = { [privateUse]: 'bmp', [supplementary]: 'astral' };
  const expected = '{"𐀀":"astral","":"bmp"}';
  assert.equal(canonicalJson(value), expected);
  assert.equal(await sha256Hex(canonicalJson(value)), '5e72745dd500f8b8d997ef851679707b89099da29d2aca4b93dfd85810ebaa20');
  const python = spawnSync(
    pythonExecutable(),
    ['-c', 'import json,sys; from pcb_agent.core.pcb_ir_v1 import canonical_json_bytes; sys.stdout.buffer.write(canonical_json_bytes(json.loads(sys.stdin.buffer.read().decode("utf-8"))))'],
    { cwd: projectRoot, input: JSON.stringify(value), encoding: 'utf8', timeout: 30_000 },
  );
  assert.ifError(python.error);
  assert.equal(python.status, 0, python.stderr);
  assert.equal(python.stdout, expected);
});

test('a response with a bad HMAC closes the connection and rejects the pending operation', async () => {
  const fields = authVectors.challenge_fields;
  const proofMessage = fields.join('\0');
  const sessionKey = await deriveSessionKey(authVectors.pairing_token, proofMessage, authVectors.proof_hex);
  const api = { sys_WebSocket: { close() {} } };
  const states = [];
  const client = new KernelConnection(api, (state, message) => states.push({ state, message }));
  client.connected = true;
  client.sessionKey = sessionKey;
  const response = {
    protocol: 'pcb-agent-ipc/1', kind: 'response',
    message_id: '00000000-0000-0000-0000-000000000004',
    in_reply_to: authVectors.auth_request.message_id, task_id: null, status: 'succeeded',
    result: { ready: true, protocol: 'pcb-agent-ipc/1', kernel_version: '0.1.0', capabilities: [] },
    auth_mac: '0'.repeat(64),
  };
  let rejectPending;
  const rejected = new Promise((_resolve, reject) => { rejectPending = reject; });
  client.pending.set(response.in_reply_to, {
    resolve() {}, reject: rejectPending, timer: null, messageId: response.in_reply_to, taskId: null, operation: 'health.get',
  });
  await client.verifyAndResolveMessage({ data: JSON.stringify(response) });
  await assert.rejects(rejected, /内核连接已关闭/);
  assert.equal(client.connected, false);
  assert.equal(client.sessionKey, null);
  assert.equal(states.at(-1).state, 'disconnected');
  assert.match(states.at(-1).message, /响应认证失败/);
});

test('a rejected pairing code explains how to recover', async () => {
  const states = [];
  let receive;
  let responseIndex = 0;
  const api = { sys_WebSocket: {
    register(_id, _uri, messageHandler, connectedHandler) {
      receive = messageHandler;
      queueMicrotask(connectedHandler);
    },
    close() {},
    send(_id, data) {
      const request = JSON.parse(data);
      const response = request.operation === 'session.hello'
        ? { protocol: 'pcb-agent-ipc/1', kind: 'response',
          message_id: '00000000-0000-0000-0000-000000000101', in_reply_to: request.message_id,
          task_id: null, status: 'challenge', result: {
            protocol: 'pcb-agent-ipc/1', challenge_id: '00000000-0000-0000-0000-000000000201',
            session_id: '00000000-0000-0000-0000-000000000202', client_nonce: request.payload.client_nonce,
            server_nonce: 'kernel_server_nonce_0123456789', expires_in_ms: 60_000,
          }, auth_mac: null }
        : { protocol: 'pcb-agent-ipc/1', kind: 'response',
          message_id: `00000000-0000-0000-0000-${String(301 + responseIndex++).padStart(12, '0')}`,
          in_reply_to: request.message_id, task_id: null, status: 'failed',
          error: { code: 'authentication_failed', retryable: false }, auth_mac: null };
      queueMicrotask(() => receive({ data: JSON.stringify(response) }));
    },
  } };
  const client = new KernelConnection(api, (state, message) => states.push({ state, message }));
  await assert.rejects(client.connect('0'.repeat(32), {
    extensionUuid: 'pcb-agent', extensionVersion: '0.1.0', coreVersion: '0.1.0',
  }), /authentication_failed/);
  assert.equal(states.at(-1).state, 'disconnected');
  assert.match(states.at(-1).message, /配对码不正确或已过期.*重新复制配对码/);
  assert.equal(client.connected, false);
});

test('a rejected host WebSocket registration points to the extension permission', async () => {
  const states = [];
  const client = new KernelConnection({ sys_WebSocket: {
    register() { throw new Error('host details must not reach the panel'); },
    send() {},
    close() {},
  } }, (state, message) => states.push({ state, message }));
  await assert.rejects(client.connect('0'.repeat(32), {
    extensionUuid: 'pcb-agent', extensionVersion: '0.1.0', coreVersion: '0.1.0',
  }), /外部交互/);
  assert.equal(states.at(-1).state, 'disconnected');
  assert.match(states.at(-1).message, /检查“外部交互”权限/);
  assert.doesNotMatch(states.at(-1).message, /host details/);
});

test('an unready kernel tells the user to restart its local launcher', async () => {
  const states = [];
  const api = { sys_WebSocket: {
    register(_id, _uri, _messageHandler, connectedHandler) { queueMicrotask(connectedHandler); },
    send() {}, close() {},
  } };
  const client = new KernelConnection(api, (state, message) => states.push({ state, message }));
  client.sendRequest = async (operation, payload) => {
    if (operation === 'session.hello') return { status: 'challenge', result: {
      protocol: 'pcb-agent-ipc/1', challenge_id: 'challenge', session_id: 'session',
      client_nonce: payload.client_nonce, server_nonce: 'kernel_server_nonce_0123456789', expires_in_ms: 60_000,
    } };
    if (operation === 'session.prove') return { status: 'succeeded', result: {
      authenticated: true, session_id: 'session', protocol: 'pcb-agent-ipc/1',
    } };
    return { status: 'succeeded', result: { ready: false, protocol: 'pcb-agent-ipc/1' } };
  };
  await assert.rejects(client.connect('0'.repeat(32), {
    extensionUuid: 'pcb-agent', extensionVersion: '0.1.0', coreVersion: '0.1.0',
  }), /尚未就绪/);
  assert.equal(states.at(-1).state, 'disconnected');
  assert.match(states.at(-1).message, /健康检查未就绪.*重启内核后重新连接/);
  assert.equal(client.connected, false);
});

test('a task-scoped protocol error must echo the pending task ID or the client closes the connection', async () => {
  const fields = authVectors.challenge_fields;
  const proofMessage = fields.join('\0');
  const sessionKey = await deriveSessionKey(authVectors.pairing_token, proofMessage, authVectors.proof_hex);
  const states = [];
  const client = new KernelConnection({ sys_WebSocket: { close() {} } }, (state, message) => states.push({ state, message }));
  client.connected = true;
  client.sessionKey = sessionKey;
  const taskId = '00000000-0000-0000-0000-000000000021';
  const response = {
    protocol: 'pcb-agent-ipc/1', kind: 'response',
    message_id: '00000000-0000-0000-0000-000000000022',
    in_reply_to: authVectors.auth_request.message_id,
    task_id: '00000000-0000-0000-0000-000000000023',
    status: 'failed', error: { code: 'idempotency_conflict', retryable: false }, auth_mac: '0'.repeat(64),
  };
  let rejectPending;
  const rejected = new Promise((_resolve, reject) => { rejectPending = reject; });
  client.pending.set(response.in_reply_to, {
    resolve() {}, reject: rejectPending, timer: null, messageId: response.in_reply_to,
    taskId, operation: 'task.submit',
  });
  await client.verifyAndResolveMessage({ data: JSON.stringify(response) });
  await assert.rejects(rejected, /内核连接已关闭/);
  assert.equal(client.connected, false);
  assert.match(states.at(-1).message, /task_id 不匹配/);
});

test('capture projection retains unknown engineering facts and passes the Python PCB-IR validator', async () => {
  for (const kind of ['schematic', 'pcb']) {
    const snapshot = captureSnapshot(kind);
    snapshot.details.components[0].componentType = observed('IC');
    snapshot.details.components[0].addIntoBom = observed(kind === 'schematic');
    if (kind === 'pcb') {
      snapshot.details.pads[0].shape = observed(['RECT', 10, 8, 50]);
      snapshot.details.pads[0].hole = observed(['ROUND', 1.25]);
    }
    const target = await targetForSnapshot(snapshot);
    const ir = await buildCapturePcbIrV1(snapshot, target);
    assert.equal(ir.schema_id, 'pcb-agent-project-ir/1');
    assert.equal(ir.adapter.editor_version, 'unknown');
    assert.equal(target.documents[0].source_sha256, null);
    assert.match(target.documents[0].capture_sha256, /^[0-9a-f]{64}$/);
    const board = ir.project.boards[0];
    assert.equal(board.coverage.layers.status, kind === 'pcb' ? 'complete' : 'unknown');
    assert.equal(board.coverage.frames.status, kind === 'pcb' ? 'partial' : 'unknown');
    assert.equal(board.coverage.constraints.status, kind === 'pcb' ? 'complete' : 'unknown');
    if (kind === 'pcb') {
      const edgeConstraint = board.constraints.find(row => row.constraint_id === 'captured:edge_clearance_mm');
      assert.equal(edgeConstraint?.value.status, 'unknown');
      assert.equal(edgeConstraint?.applicability.value, 'board');
    }
    assert.equal(board.coverage.bindings.status, 'unknown');
    assert.equal(board.coverage.primitives.status, kind === 'pcb' ? 'partial' : 'unknown');
    const projectedComponent = kind === 'pcb'
      ? board.components[0]
      : ir.project.schematics[0].pages[0].components[0];
    assert.equal(projectedComponent.reference.value, 'U1');
    assert.equal(projectedComponent.native_attributes.component_type.value, 'IC');
    assert.deepEqual(projectedComponent.native_attributes.component_type.evidence_refs.map(row => row.field_path), [
      '/details/components/0/componentType',
    ]);
    assert.equal(projectedComponent.native_attributes.add_into_bom.value, kind === 'schematic');
    assert.deepEqual(projectedComponent.native_attributes.add_into_bom.evidence_refs.map(row => row.field_path), [
      '/details/components/0/addIntoBom',
    ]);
    assert.equal(projectedComponent.native_attributes.name.value, 'Example');
    assert.equal(projectedComponent.native_attributes.manufacturer.value, 'Example Manufacturer');
    assert.equal(projectedComponent.native_attributes.manufacturer_id.value, 'M-001');
    assert.equal(projectedComponent.native_attributes.model.status, 'unknown');
    assert.equal(projectedComponent.native_attributes.supplier.value, 'JLC');
    assert.deepEqual(JSON.parse(projectedComponent.native_attributes.other_properties_json.value), { Value: 'Example Part' });
    assert.deepEqual(projectedComponent.native_attributes.other_properties_json.evidence_refs.map(row => row.field_path), [
      '/details/components/0/otherProperty',
    ]);
    if (kind === 'pcb') {
      assert.equal(board.layers.length, 4);
      assert.equal(board.layers[1].enabled.value, true);
      assert.equal(board.layers[2].enabled.value, false);
      assert.deepEqual(board.primitives.map(item => item.kind), ['track', 'arc', 'via', 'board_outline', 'copper_region']);
      assert.equal(board.coverage.frames.observed, 1);
      assert.equal(board.frames[0].frame_id, board.primitives[0].geometry.value.frame_id);
      assert.equal(board.frames[0].unit, 'mil');
      assert.equal(board.frames[0].handedness.status, 'unknown');
      assert.deepEqual(board.primitives[0].geometry, {
        status: 'derived', value: {
          kind: 'segment', frame_id: board.frames[0].frame_id,
          center: null,
          points: [
            { x: { value: '10', unit: 'mil' }, y: { value: '20', unit: 'mil' }, frame_id: board.frames[0].frame_id },
            { x: { value: '30', unit: 'mil' }, y: { value: '40', unit: 'mil' }, frame_id: board.frames[0].frame_id },
          ],
          width: {
            status: 'derived', value: { value: '6', unit: 'mil' },
            evidence_refs: [expectedEvidenceReference(target, '/details/copperPrimitives/0/lineWidth')],
            limitation_codes: ['pcb_native_unit_from_installed_api_docs', 'host_runtime_geometry_unverified'],
          },
          height: null,
          radius: null,
          opaque_payload: null,
        },
        evidence_refs: [
          expectedEvidenceReference(target, '/details/copperPrimitives/0/startX'),
          expectedEvidenceReference(target, '/details/copperPrimitives/0/startY'),
          expectedEvidenceReference(target, '/details/copperPrimitives/0/endX'),
          expectedEvidenceReference(target, '/details/copperPrimitives/0/endY'),
          expectedEvidenceReference(target, '/details/copperPrimitives/0/lineWidth'),
          expectedEvidenceReference(target, '/details/copperPrimitives/0/primitiveLock'),
        ],
        limitation_codes: [
          'pcb_native_unit_from_installed_api_docs', 'native_board_origin_not_documented',
          'host_runtime_geometry_unverified',
        ],
      });
      assert.equal(board.primitives[1].geometry.status, 'derived');
      assert.equal(board.primitives[1].geometry.value.kind, 'arc');
      assert.deepEqual(board.primitives[1].geometry.value.center, {
        status: 'unknown', evidence_refs: [
          expectedEvidenceReference(target, '/details/copperPrimitives/1/startX'),
          expectedEvidenceReference(target, '/details/copperPrimitives/1/startY'),
          expectedEvidenceReference(target, '/details/copperPrimitives/1/endX'),
          expectedEvidenceReference(target, '/details/copperPrimitives/1/endY'),
          expectedEvidenceReference(target, '/details/copperPrimitives/1/lineWidth'),
          expectedEvidenceReference(target, '/details/copperPrimitives/1/arcAngle'),
          expectedEvidenceReference(target, '/details/copperPrimitives/1/primitiveLock'),
        ], limitation_codes: ['native_arc_center_not_mapped'],
      });
      assert.equal(board.primitives[1].geometry.value.radius.status, 'unknown');
      assert.equal(board.primitives[2].geometry.status, 'derived');
      assert.equal(board.primitives[2].geometry.value.kind, 'via');
      assert.equal(board.primitives[2].geometry.value.radius.value.value, '20');
      assert.equal(board.primitives[2].geometry.value.radius.value.unit, 'mil');
      assert.equal(board.primitives[2].geometry.value.center.value.x.value, '90');
      assert.ok(board.primitives[2].geometry.limitation_codes.includes('via_drill_and_layer_span_remain_raw_only'));
      const rawTrackGeometry = JSON.parse(board.primitives[0].native_geometry_json.value);
      assert.deepEqual(rawTrackGeometry, {
        schema_id: 'pcb-agent-native-geometry/1', source_kind: 'line',
        coordinate_unit: 'unknown', coordinate_frame: 'unknown',
        fields: {
          startX: { status: 'observed', valueType: 'number', value: 10 },
          startY: { status: 'observed', valueType: 'number', value: 20 },
          endX: { status: 'observed', valueType: 'number', value: 30 },
          endY: { status: 'observed', valueType: 'number', value: 40 },
          lineWidth: { status: 'observed', valueType: 'number', value: 6 },
          primitiveLock: { status: 'observed', valueType: 'boolean', value: false },
        },
      });
      assert.deepEqual(board.primitives[0].native_geometry_json.evidence_refs.map(item => item.field_path), [
        '/details/copperPrimitives/0/startX', '/details/copperPrimitives/0/startY',
        '/details/copperPrimitives/0/endX', '/details/copperPrimitives/0/endY',
        '/details/copperPrimitives/0/lineWidth', '/details/copperPrimitives/0/primitiveLock',
      ]);
      const rawViaGeometry = JSON.parse(board.primitives[2].native_geometry_json.value);
      assert.equal(rawViaGeometry.fields.x.value, 90);
      assert.deepEqual(rawViaGeometry.fields.viaType, { status: 'unknown', reason: 'native_geometry_field_not_observed' });
      assert.equal(rawViaGeometry.coordinate_unit, 'unknown');
      const rawOutlineGeometry = JSON.parse(board.primitives[3].native_geometry_json.value);
      assert.deepEqual(rawOutlineGeometry.fields.polygonSource.value, ['R', 100, 200, 300, 400, 0, 0]);
      const rawCopperPourGeometry = JSON.parse(board.primitives[4].native_geometry_json.value);
      assert.deepEqual(rawCopperPourGeometry.fields.complexPolygonSource.value, ['M', 10, 20, 30, 40]);
      assert.equal(rawCopperPourGeometry.fields.pourName.value, 'GND plane');
      assert.equal(board.primitives[4].native_kind, 'Pour');
      assert.equal(board.primitives[0].layer_ids.value[0], '1');
      assert.equal(board.primitives[0].net_id.value.net_id, 'net:GND');
      assert.equal(board.primitives[2].layer_ids.status, 'unknown');
      assert.equal(board.coverage.primitives.status, 'partial');
      assert.equal(board.constraints.length, 2);
      assert.equal(board.constraints[0].constraint_id, 'region:region-1');
      assert.deepEqual(board.constraints[0].kind.value, 'opaque');
      assert.equal(board.constraints[0].applicability.status, 'unknown');
      assert.deepEqual(board.constraints[0].value.value.rule_type.value, [2, 5]);
      assert.equal(board.constraints[0].value.value.region_name.status, 'unknown');
      assert.deepEqual(board.constraints[0].value.value.polygon_source.value, ['R', 100, 200, 300, 400, 0, 0]);
      assert.equal(board.components[0].locked.status, 'observed');
      assert.equal(board.components[0].locked.value, true);
      assert.equal(board.components[0].fixed.status, 'unknown');
      assert.equal(board.components[0].pose.status, 'unknown');
      const nativeComponentPose = JSON.parse(board.components[0].native_pose_json.value);
      assert.deepEqual(nativeComponentPose, {
        schema_id: 'pcb-agent-native-component-pose/1',
        coordinate_frame: 'unknown', coordinate_unit: 'unknown', rotation_convention: 'unknown',
        mirror_convention: 'unknown',
        fields: {
          x: { status: 'observed', valueType: 'number', value: 100 },
          y: { status: 'observed', valueType: 'number', value: 200 },
          rotation: { status: 'observed', valueType: 'number', value: 90 },
          mirror: { status: 'unknown', reason: 'mirror_not_read' },
        },
      });
      assert.deepEqual(board.components[0].native_pose_json.evidence_refs.map(item => item.field_path), [
        '/details/components/0/x', '/details/components/0/y',
        '/details/components/0/rotation', '/details/components/0/mirror',
      ]);
      assert.deepEqual(board.components[0].pads[0].shape.kind, {
        status: 'observed', value: 'rectangle',
        evidence_refs: [expectedEvidenceReference(target, '/details/pads/0/shape')], limitation_codes: [],
      });
      assert.deepEqual(board.components[0].pads[0].shape.opaque_payload, {
        status: 'observed', value: { native_json: '["RECT",10,8,50]', native_hole_json: '["ROUND",1.25]' },
        evidence_refs: [
          expectedEvidenceReference(target, '/details/pads/0/shape'),
          expectedEvidenceReference(target, '/details/pads/0/hole'),
        ], limitation_codes: [],
      });
      assert.deepEqual(board.components[0].pads[0].shape.width.value, { value: '10', unit: 'mil' });
      assert.deepEqual(board.components[0].pads[0].shape.height.value, { value: '8', unit: 'mil' });
      assert.deepEqual(board.components[0].pads[0].shape.corner_radius.value, { value: '2', unit: 'mil' });
      assert.deepEqual(board.components[0].pads[0].shape.hole_diameter.value, { value: '1.25', unit: 'mil' });
      assert.equal(board.components[0].pads[0].local_position.status, 'unknown');
      assert.deepEqual(board.components[0].pads[0].native_pad_type, {
        status: 'observed', value: 1,
        evidence_refs: [{
          artifact_sha256: target.documents[0].capture_sha256,
          adapter_id: 'lceda', editor_version: 'unknown',
          capture_id: `api-capture-${target.documents[0].capture_sha256.slice(0, 24)}`,
          native_document: { adapter_id: 'lceda', document_type: 'pcb', native_id: 'pcb-document-1' },
          field_path: '/details/pads/0/padType', native_object_id: null,
        }], limitation_codes: [],
      });
      assert.equal(board.components[0].pads[0].plated.status, 'observed');
      assert.equal(board.components[0].pads[0].plated.value, true);
      assert.deepEqual(board.components[0].pads[0].locked, {
        status: 'observed', value: true,
        evidence_refs: [expectedEvidenceReference(target, '/details/pads/0/primitiveLock')],
        limitation_codes: [],
      });
      assert.deepEqual(board.components[0].pads[0].layer_ids, {
        status: 'observed', value: ['1'], evidence_refs: [
          expectedEvidenceReference(target, '/details/pads/0/layer'),
          expectedEvidenceReference(target, '/details/layers/0/id'),
        ], limitation_codes: [],
      });
      const ambiguousLayerSnapshot = captureSnapshot('pcb');
      ambiguousLayerSnapshot.details.layers[1].id = observed(1);
      const ambiguousTarget = await targetForSnapshot(ambiguousLayerSnapshot);
      const ambiguousLayerIr = await buildCapturePcbIrV1(ambiguousLayerSnapshot, ambiguousTarget);
      assert.deepEqual(ambiguousLayerIr.project.boards[0].components[0].pads[0].layer_ids, {
        status: 'unknown',
        evidence_refs: [expectedEvidenceReference(ambiguousTarget, '/details/pads/0/layer')],
        limitation_codes: ['native_pad_layer_id_ambiguous_in_layer_inventory'],
      });
      assert.equal(board.components[0].pads[0].raw_hole_offset_x.value, '1.25');
      assert.equal(board.components[0].pads[0].raw_hole_offset_y.value, '-0.5');
      assert.equal(board.components[0].pads[0].raw_hole_rotation.value, '90');
      assert.equal(board.components[0].pads[0].local_position.status, 'unknown');
      assert.equal(board.components[0].pads[0].local_angle_degrees.status, 'unknown');
      assert.equal(board.components[0].pads[0].mirrored_x.status, 'unknown');
      const nativePadPose = JSON.parse(board.components[0].pads[0].native_pose_json.value);
      assert.deepEqual(nativePadPose, {
        schema_id: 'pcb-agent-native-pad-pose/1',
        coordinate_frame: 'unknown', coordinate_unit: 'unknown', rotation_convention: 'unknown',
        fields: {
          x: { status: 'observed', valueType: 'number', value: 10 },
          y: { status: 'observed', valueType: 'number', value: 20 },
          rotation: { status: 'observed', valueType: 'number', value: 0 },
        },
      });
      assert.deepEqual(board.components[0].pads[0].native_pose_json.evidence_refs.map(item => item.field_path), [
        '/details/pads/0/x', '/details/pads/0/y', '/details/pads/0/rotation',
      ]);

      const partialPoseSnapshot = captureSnapshot('pcb');
      partialPoseSnapshot.details.pads[0].x = unknown('api_getter_x_unavailable');
      const partialPoseIr = await buildCapturePcbIrV1(partialPoseSnapshot, await targetForSnapshot(partialPoseSnapshot));
      const partialPose = JSON.parse(partialPoseIr.project.boards[0].components[0].pads[0].native_pose_json.value);
      assert.deepEqual(partialPose.fields.x, { status: 'unknown', reason: 'api_getter_x_unavailable' });

      const untypedLockSnapshot = captureSnapshot('pcb');
      untypedLockSnapshot.details.components[0].primitiveLock = observed('locked');
      const untypedLockIr = await buildCapturePcbIrV1(untypedLockSnapshot, await targetForSnapshot(untypedLockSnapshot));
      assert.equal(untypedLockIr.project.boards[0].components[0].locked.status, 'unknown');
    } else {
      const schematicPin = ir.project.schematics[0].pages[0].components[0].pins[0];
      assert.deepEqual(schematicPin.net_id, {
        status: 'observed', value: { net_id: 'net:VCC' },
        evidence_refs: [{
          artifact_sha256: target.documents[0].capture_sha256,
          adapter_id: 'lceda', editor_version: 'unknown',
          capture_id: `api-capture-${target.documents[0].capture_sha256.slice(0, 24)}`,
          native_document: { adapter_id: 'lceda', document_type: 'schematic_page', native_id: 'schematic-page-1' },
          field_path: '/details/pins/0/net', native_object_id: null,
        }], limitation_codes: [],
      });
      assert.deepEqual(board.nets.map(net => net.net_id), ['net:WIRE_ONLY', 'net:VCC']);
      assert.equal(board.coverage.nets.status, 'partial');
      assert.ok(board.nets.every(net => net.members.length === 0 && net.member_coverage.status === 'partial'));
      assert.equal(ir.project.schematics[0].pages[0].components[0].pins[0].explicit_no_connect.status, 'observed');
    }

    const validation = runPythonIrValidator(ir);
    assert.ifError(validation.error);
    assert.equal(validation.status, 0, validation.stderr);
    assert.deepEqual(JSON.parse(validation.stdout), []);

    if (kind === 'pcb') {
      const noHoleSnapshot = captureSnapshot('pcb');
      noHoleSnapshot.details.pads[0].hole = observed(null);
      const noHoleTarget = await targetForSnapshot(noHoleSnapshot);
      const noHoleIr = await buildCapturePcbIrV1(noHoleSnapshot, noHoleTarget);
      const padShape = noHoleIr.project.boards[0].components[0].pads[0].shape;
      assert.equal(padShape.hole_diameter.status, 'unknown');
      assert.equal(padShape.opaque_payload.value.native_hole_json, 'null');
      const noHoleValidation = runPythonIrValidator(noHoleIr);
      assert.ifError(noHoleValidation.error);
      assert.equal(noHoleValidation.status, 0, noHoleValidation.stderr);
      assert.deepEqual(JSON.parse(noHoleValidation.stdout), []);
    }
  }
});

test('PCB-IR keeps unavailable native component type explicitly unknown', async () => {
  const snapshot = captureSnapshot('schematic');
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const component = ir.project.schematics[0].pages[0].components[0];

  assert.equal(component.native_attributes.component_type.status, 'unknown');
  assert.equal(component.native_attributes.component_type.limitation_codes[0], 'type_not_read');
  assert.deepEqual(component.native_attributes.component_type.evidence_refs.map(row => row.field_path), [
    '/details/components/0/componentType',
  ]);
});

test('PCB-IR maps MULTI Pads only from a complete active copper layer inventory', async () => {
  const makeMultiPadIr = async mutate => {
    const snapshot = captureSnapshot('pcb');
    snapshot.details.pads[0].layer = observed(12);
    mutate?.(snapshot);
    const target = await targetForSnapshot(snapshot);
    const ir = await buildCapturePcbIrV1(snapshot, target);
    return { fact: ir.project.boards[0].components[0].pads[0].layer_ids, target };
  };

  const complete = await makeMultiPadIr();
  assert.deepEqual(complete.fact, {
    status: 'observed', value: ['1', '3', '2'], evidence_refs: [
      expectedEvidenceReference(complete.target, '/details/pads/0/layer'),
      expectedEvidenceReference(complete.target, '/statistics/copperLayers'),
      ...[0, 1, 2, 3].flatMap(index => [
        expectedEvidenceReference(complete.target, `/details/layers/${index}/id`),
        expectedEvidenceReference(complete.target, `/details/layers/${index}/type`),
        expectedEvidenceReference(complete.target, `/details/layers/${index}/layerStatus`),
      ]),
    ], limitation_codes: [],
  });

  const incompleteInventories = [
    ['IDs duplicate after canonicalization', snapshot => { snapshot.details.layers[1].id = observed('1'); }],
    ['empty string layer identity', snapshot => { snapshot.details.layers[1].id = observed(''); }],
    ['unsafe integer layer identity', snapshot => { snapshot.details.layers[1].id = observed(Number.MAX_SAFE_INTEGER + 1); }],
    ['missing layer state', snapshot => { snapshot.details.layers[1].layerStatus = unknown('layer_status_not_captured'); }],
    ['copper layer count mismatch', snapshot => { snapshot.statistics.copperLayers.value.count += 1; }],
    ['zero copper layers', snapshot => {
      snapshot.details.layers = [];
      snapshot.statistics.copperLayers.value.count = 0;
    }],
  ];
  for (const [label, mutate] of incompleteInventories) {
    const { fact } = await makeMultiPadIr(mutate);
    assert.equal(fact.status, 'unknown', label);
    assert.equal(fact.limitation_codes[0], label === 'zero copper layers'
      ? 'native_pad_multi_layer_inventory_empty'
      : 'native_pad_multi_layer_inventory_incomplete', label);
    assert.deepEqual(fact.value, undefined, label);
  }
});

test('PCB-IR keeps unavailable AddIntoBom explicitly unknown with field evidence', async () => {
  const snapshot = captureSnapshot('schematic');
  snapshot.details.components[0].addIntoBom = unknown('api_missing:getState_AddIntoBom');
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const fact = ir.project.schematics[0].pages[0].components[0].native_attributes.add_into_bom;

  assert.equal(fact.status, 'unknown');
  assert.equal(fact.limitation_codes[0], 'api_missing:getState_AddIntoBom');
  assert.deepEqual(fact.evidence_refs.map(row => row.field_path), ['/details/components/0/addIntoBom']);
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);
});

test('PCB-IR retains boolean Pad lock evidence and accepts older records without it', async () => {
  for (const lock of [true, false, null]) {
    const snapshot = captureSnapshot('pcb');
    snapshot.details.pads[0].primitiveLock = lock === null ? unknown('api_missing:getState_PrimitiveLock') : observed(lock);
    const target = await targetForSnapshot(snapshot);
    const ir = await buildCapturePcbIrV1(snapshot, target);
    const fact = ir.project.boards[0].components[0].pads[0].locked;
    assert.equal(fact.status, lock === null ? 'unknown' : 'observed');
    if (lock !== null) assert.equal(fact.value, lock);
    const validation = runPythonIrValidator(ir);
    assert.ifError(validation.error);
    assert.equal(validation.status, 0, validation.stderr);
    assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);
  }

  const snapshot = captureSnapshot('pcb');
  const target = await targetForSnapshot(snapshot);
  const legacyIr = await buildCapturePcbIrV1(snapshot, target);
  delete legacyIr.project.boards[0].components[0].pads[0].locked;
  const legacyValidation = spawnSync(pythonExecutable(), ['-c', [
    'import json,sys',
    'from pcb_agent.core.pcb_ir_v1 import decode_ir, payload_sha256, validate_ir',
    'raw=json.load(sys.stdin)',
    'raw["project"]["boards"][0]["components"][0]["pads"][0].pop("locked",None)',
    'decoded=decode_ir(json.dumps(raw),validate=False)',
    'raw["payload_sha256"]=payload_sha256(decoded.project)',
    'model=decode_ir(json.dumps(raw))',
    'errors=[d.code for d in validate_ir(model) if d.level.value=="error"]',
    'print(json.dumps({"locked":model.project.boards[0].components[0].pads[0].locked,"errors":errors}))',
  ].join(';')], { cwd: projectRoot, input: JSON.stringify(legacyIr), encoding: 'utf8', timeout: 30_000 });
  assert.ifError(legacyValidation.error);
  assert.equal(legacyValidation.status, 0, legacyValidation.stderr);
  assert.deepEqual(JSON.parse(legacyValidation.stdout), { locked: null, errors: [] });
});

test('PCB-IR maps copper primitive lock facts without inferring unavailable values', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.copperPrimitives[0].primitiveLock = observed(true);
  snapshot.details.copperPrimitives[1].primitiveLock = observed(false);
  snapshot.details.copperPrimitives[2].primitiveLock = unknown('api_missing:getState_PrimitiveLock');
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const [line, arc, via] = ir.project.boards[0].primitives;

  assert.deepEqual(line.locked, {
    status: 'observed', value: true,
    evidence_refs: [expectedEvidenceReference(target, '/details/copperPrimitives/0/primitiveLock')],
    limitation_codes: [],
  });
  assert.equal(arc.locked.status, 'observed');
  assert.equal(arc.locked.value, false);
  assert.equal(via.locked.status, 'unknown');
  assert.deepEqual(via.locked.limitation_codes, ['api_missing:getState_PrimitiveLock']);
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);
});

test('PCB-IR preserves observed poured copper fills without treating them as pour geometry or net facts', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.statistics.pouredCopperRegions = observed({ count: 2, scope: 'current_pcb_document', fillCount: 1 });
  snapshot.details.pouredCopperRegions = [
    {
      primitiveId: observed('fill-1'), pourPrimitiveId: observed('pour-1'), layer: observed(1),
      fills: observed([{ id: 'fill-item-1', lineWidth: 4, fill: 2, pathSource: ['R', 1, 2, 3, 4, 0, 0] }]),
    },
    {
      primitiveId: observed('fill-2'), pourPrimitiveId: unknown('parent_pour_identity_not_read'),
      layer: unknown('fill_layer_not_read'), fills: unknown('fill_inventory_not_read'),
    },
  ];
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const fill = ir.project.boards[0].primitives.find(item => item.primitive_id === 'poured:fill-1');

  assert.ok(fill);
  assert.equal(fill.kind, 'copper_region');
  assert.equal(fill.native_kind, 'Poured');
  assert.equal(fill.locked.status, 'unknown');
  assert.deepEqual(fill.locked.limitation_codes, ['poured_primitive_lock_not_exposed']);
  assert.equal(fill.geometry.status, 'unknown');
  assert.equal(fill.net_id.status, 'unknown');
  assert.deepEqual(fill.layer_ids.value, ['1']);
  const raw = JSON.parse(fill.native_geometry_json.value);
  assert.deepEqual(raw.fields.pourPrimitiveId, { status: 'observed', valueType: 'string', value: 'pour-1' });
  assert.deepEqual(raw.fields.fills, {
    status: 'observed', valueType: 'array',
    value: [{ id: 'fill-item-1', lineWidth: 4, fill: 2, pathSource: ['R', 1, 2, 3, 4, 0, 0] }],
  });
  const uncertainFill = ir.project.boards[0].primitives.find(item => item.primitive_id === 'poured:fill-2');
  assert.ok(uncertainFill);
  const uncertainRaw = JSON.parse(uncertainFill.native_geometry_json.value);
  assert.deepEqual(uncertainRaw.fields.pourPrimitiveId, {
    status: 'unknown', reason: 'parent_pour_identity_not_read',
  });
  assert.deepEqual(uncertainRaw.fields.layer, { status: 'unknown', reason: 'fill_layer_not_read' });
  assert.deepEqual(uncertainRaw.fields.fills, { status: 'unknown', reason: 'fill_inventory_not_read' });
  assert.equal(uncertainFill.layer_ids.status, 'unknown');
  assert.equal(raw.coordinate_unit, 'unknown');
  assert.equal(raw.coordinate_frame, 'unknown');
  assert.equal(ir.project.boards[0].coverage.primitives.status, 'partial');
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);
});

test('PCB-IR reconciles native primitive identities and retains an unsupported copper type', async () => {
  const snapshot = captureSnapshot('pcb');
  const types = ['Arc', 'Component', 'Pad', 'ComponentPad', 'Polyline', 'Pour', 'Fill', 'Region',
    'Line', 'Via', 'Dimension', 'Image', 'Object', 'Poured', 'String', 'Attribute'];
  const inventory = [
    { primitiveId: 'component-1', type: 'Component', layerId: 1 },
    { primitiveId: 'pad-1', type: 'ComponentPad', layerId: 1 },
    { primitiveId: 'line-1', type: 'Line', layerId: 1 },
    { primitiveId: 'arc-1', type: 'Arc', layerId: 2 },
    { primitiveId: 'via-1', type: 'Via', layerId: 1 },
    { primitiveId: 'outline-1', type: 'Polyline', layerId: 11 },
    { primitiveId: 'pour-1', type: 'Pour', layerId: 1 },
    { primitiveId: 'region-1', type: 'Region', layerId: 1 },
    { primitiveId: 'fill-1', type: 'Fill', layerId: 1 },
  ];
  const typeCounts = Object.fromEntries(types.map(type => [type, 0]));
  for (const row of inventory) typeCounts[row.type] += 1;
  snapshot.details.primitiveInventory = inventory;
  snapshot.statistics.primitiveInventory = observed({
    count: inventory.length, scope: 'current_pcb_document', typeCounts,
  });

  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const board = ir.project.boards[0];
  const fill = board.primitives.find(row => row.primitive_id === 'fill-1');

  assert.deepEqual(board.coverage.primitives, { status: 'complete', expected: 7, observed: 7, omitted_reason: null });
  assert.equal(fill.kind, 'other');
  assert.equal(fill.native_kind, 'Fill');
  assert.deepEqual(fill.geometry.limitation_codes, ['native_fill_geometry_not_mapped']);
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);

  const unavailableInventorySnapshot = captureSnapshot('pcb');
  unavailableInventorySnapshot.details.primitiveInventory = [];
  unavailableInventorySnapshot.statistics.primitiveInventory = unknown('api_missing:pcb_Primitive.findPrimitives');
  const unavailableInventoryIr = await buildCapturePcbIrV1(
    unavailableInventorySnapshot, await targetForSnapshot(unavailableInventorySnapshot));
  assert.equal(unavailableInventoryIr.project.boards[0].coverage.primitives.status, 'partial');
  assert.equal(unavailableInventoryIr.project.boards[0].coverage.primitives.omitted_reason,
    'primitive_inventory_api_unavailable');
});

test('PCB-IR preserves PCB Net raw length JSON and evidence without assigning units', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.nets = [
    { name: observed('GND'), length: observed(25.5) },
    { name: observed('AUX'), length: observed('12.75') },
    { name: observed('CLK'), length: unknown('api_length_not_read') },
  ];
  snapshot.statistics.nets = observed({ count: 3, scope: 'current_pcb_document' });
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const nets = new Map(ir.project.boards[0].nets.map(net => [net.name.value, net]));

  assert.equal(JSON.parse(nets.get('GND').native_length_json.value), 25.5);
  assert.equal(JSON.parse(nets.get('AUX').native_length_json.value), '12.75');
  assert.equal(nets.get('CLK').native_length_json.status, 'unknown');
  assert.equal(nets.get('CLK').native_length_json.limitation_codes[0], 'api_length_not_read');
  assert.deepEqual(nets.get('GND').native_length_json.evidence_refs.map(item => item.field_path), [
    '/details/nets/0/length',
  ]);

  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout).filter(item => item.level === 'error'), []);
});

test('PCB-IR retains a captured pad with unresolved owner without inventing a component Net member', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.pads.push({
    ...snapshot.details.pads[0],
    primitiveId: observed('pad-unassigned'),
    parentComponentPrimitiveId: observed('component-missing'),
    componentPrimitiveId: unknown('parent_component_not_present_in_component_inventory'),
    number: observed('2'),
    net: observed(''),
  });
  snapshot.statistics.physicalPads = observed({ count: 2, scope: 'current_pcb_document' });

  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];
  const unassigned = board.unassigned_pads[0];

  assert.equal(board.components[0].pads.length, 1);
  assert.equal(board.components[0].pads[0].pad_id, 'pad-1');
  assert.equal(unassigned.pad.pad_id, 'pad-unassigned');
  assert.equal(unassigned.pad.pad_number.value, '2');
  assert.deepEqual(unassigned.pad.net_id.value, { net_id: null });
  assert.deepEqual(unassigned.reported_parent_component_primitive_id.value, 'component-missing');
  assert.equal(unassigned.owner_resolution.status, 'unknown');
  assert.equal(unassigned.pad.shape.opaque_payload.value.native_json,
    JSON.stringify(snapshot.details.pads[0].shape.value));
  const nativePose = JSON.parse(unassigned.pad.native_pose_json.value);
  assert.equal(nativePose.fields.x.value, 10);
  assert.equal(nativePose.fields.y.value, 20);
  assert.equal(nativePose.coordinate_unit, 'unknown');
  assert.deepEqual(board.coverage.pads, { status: 'complete', expected: 2, observed: 2, omitted_reason: null });
  assert.deepEqual(board.nets[0].members.map(member => [member.component_id, member.terminal_id]), [
    ['component-1', 'pad-1'],
  ]);

  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);
});

test('PCB-IR preserves an explicitly empty native Pad net as known unconnected', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.pads[0].net = observed('');

  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const board = ir.project.boards[0];
  const pad = board.components[0].pads[0];

  assert.equal(pad.net_id.status, 'observed');
  assert.deepEqual(pad.net_id.value, { net_id: null });
  assert.deepEqual(pad.net_id.evidence_refs.map(item => item.field_path), [
    '/details/pads/0/net',
  ]);
  assert.equal(board.nets.some(net => net.members.some(member => member.terminal_id === pad.pad_id)), false);
});

test('PCB-IR maps documented pad outline kinds and preserves an observed hole when shape is unknown', async () => {
  for (const [shape, expectedKind] of [
    [['ELLIPSE', 5, 5], 'circle'],
    [['ELLIPSE', 10, 5], 'ellipse'],
    [['OVAL', 10, 5], 'oval'],
    [['NGON', 8, 6], 'polygon'],
    [['POLYGON', [[0, 0], [10, 0], [10, 10]]], 'polygon'],
  ]) {
    const snapshot = captureSnapshot('pcb');
    snapshot.details.pads[0].shape = observed(shape);
    const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
    assert.equal(ir.project.boards[0].components[0].pads[0].shape.kind.value, expectedKind);
  }

  for (const [rawShape, expectedRadius] of [
    [['RECT', 35.4, 37.4, 50], '8.85'],
    [['RECT', 10, 8, 100], '4'],
  ]) {
    const snapshot = captureSnapshot('pcb');
    snapshot.details.pads[0].shape = observed(rawShape);
    const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
    assert.deepEqual(ir.project.boards[0].components[0].pads[0].shape.corner_radius.value,
      { value: expectedRadius, unit: 'mil' });
  }

  const oversizedRound = captureSnapshot('pcb');
  oversizedRound.details.pads[0].shape = observed(['RECT', 10, 8, 101]);
  const oversizedIr = await buildCapturePcbIrV1(oversizedRound, await targetForSnapshot(oversizedRound));
  assert.equal(oversizedIr.project.boards[0].components[0].pads[0].shape.corner_radius.status, 'unknown');

  const malformedPolygon = captureSnapshot('pcb');
  malformedPolygon.details.pads[0].shape = observed(['POLYGON', {}]);
  const malformedIr = await buildCapturePcbIrV1(malformedPolygon, await targetForSnapshot(malformedPolygon));
  assert.equal(malformedIr.project.boards[0].components[0].pads[0].shape.kind.status, 'unknown');
  assert.equal(malformedIr.project.boards[0].components[0].pads[0].shape.opaque_payload.status, 'observed');

  const snapshot = captureSnapshot('pcb');
  snapshot.details.pads[0].shape = unknown('native_shape_unavailable');
  snapshot.details.pads[0].hole = observed(['SLOT', 1, 2]);
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const shape = ir.project.boards[0].components[0].pads[0].shape;
  assert.equal(shape.kind.status, 'unknown');
  assert.equal(shape.hole_diameter.status, 'unknown');
  assert.deepEqual(shape.opaque_payload, {
    status: 'observed', value: { native_hole_json: '["SLOT",1,2]' },
    evidence_refs: [expectedEvidenceReference(target, '/details/pads/0/hole')], limitation_codes: [],
  });
});

test('PCB-IR component Pad coverage counts rows with duplicate native Pad identities', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.pads.push(
    ...[0, 1].map(() => ({ ...snapshot.details.pads[0], primitiveId: observed('pad-duplicate') })),
  );
  snapshot.statistics.physicalPads = observed({ count: 3, scope: 'current_pcb_document' });

  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];

  assert.equal(board.components[0].pads.length, 1);
  assert.deepEqual(board.components[0].coverage.pads, {
    status: 'partial', expected: 3, observed: 1, omitted_reason: 'pad_owner_or_native_identity_may_be_incomplete',
  });
  assert.deepEqual(board.coverage.pads, {
    status: 'partial', expected: 3, observed: 1, omitted_reason: 'physical_pad_identity_or_inventory_count_incomplete',
  });

  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);
});

test('PCB-IR preserves unknown per-net clearance as incomplete candidate coverage', async () => {
  const snapshot = captureSnapshot('pcb');
  const observedNumber = value => ({ status: 'observed', value: { value, unit: 'mm' }, reason: null });
  const unknownNumber = reason => ({ status: 'unknown', value: null, reason });
  snapshot.statistics.routingRuleFacts = {
    status: 'observed', reason: null, value: {
      trace_width_mm: observedNumber('0.2'),
      clearance_mm: unknownNumber('net_clearance_rule_conflict'),
      via_diameter_mm: observedNumber('0.6'),
      via_clearance_mm: observedNumber('0.2'),
      via_drill_mm: unknownNumber('net_via_drill_not_observed'),
      edge_clearance_mm: observedNumber('0.3'),
      per_net: { GND: {
        trace_width_mm: observedNumber('0.2'),
        clearance_mm: unknownNumber('net_clearance_rule_conflict'),
        via_diameter_mm: observedNumber('0.6'),
        via_clearance_mm: observedNumber('0.2'),
        via_drill_mm: unknownNumber('net_via_drill_not_observed'),
      } },
    },
  };
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];
  assert.equal(board.coverage.constraints.status, 'partial');
  assert.equal(board.constraints.some(row => row.constraint_id === 'captured:net:GND:clearance_mm'), false);
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
});

test('PCB-IR preserves observed library identities without claiming library completeness', async () => {
  const snapshot = captureSnapshot('pcb');
  Object.assign(snapshot.details.components[0], {
    libraryComponentLibraryUuid: observed('device-lib'),
    libraryComponentUuid: observed('device-123'),
    footprintLibraryUuid: observed('footprint-lib'),
    footprintUuid: observed('footprint-456'),
  });
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const boardComponent = ir.project.boards[0].components[0];
  const device = ir.project.devices[0];
  const footprint = ir.project.footprints[0];

  assert.deepEqual(boardComponent.device_identity.value, {
    adapter_id: 'lceda', document_type: 'device', native_id: '["device-lib","device-123"]',
  });
  assert.deepEqual(boardComponent.device_identity.evidence_refs.map(row => row.field_path), [
    '/details/components/0/libraryComponentLibraryUuid', '/details/components/0/libraryComponentUuid',
  ]);
  assert.deepEqual(boardComponent.footprint_identity.value, {
    adapter_id: 'lceda', document_type: 'footprint', native_id: '["footprint-lib","footprint-456"]',
  });
  assert.deepEqual(boardComponent.footprint_identity.evidence_refs.map(row => row.field_path), [
    '/details/components/0/footprintLibraryUuid', '/details/components/0/footprintUuid',
  ]);
  assert.equal(device.identity.native_id, boardComponent.device_identity.value.native_id);
  assert.equal(footprint.identity.native_id, boardComponent.footprint_identity.value.native_id);
  assert.deepEqual(device.footprints.value, [footprint.identity]);
  assert.equal(device.coverage.footprints.status, 'partial');
  assert.equal(footprint.coverage.pads.status, 'unknown');
  assert.equal(footprint.pads.length, 0);
  assert.equal(ir.project.coverage.devices.status, 'partial');
  assert.equal(ir.project.coverage.footprints.status, 'partial');

  const knownValidation = runPythonIrValidator(ir);
  assert.ifError(knownValidation.error);
  assert.equal(knownValidation.status, 0, knownValidation.stderr);
  assert.deepEqual(JSON.parse(knownValidation.stdout), []);

  const incomplete = captureSnapshot('pcb');
  Object.assign(incomplete.details.components[0], {
    libraryComponentLibraryUuid: unknown('device_library_namespace_missing'),
    libraryComponentUuid: observed('device-123'),
    footprintLibraryUuid: observed('footprint-lib'),
    footprintUuid: unknown('footprint_object_uuid_missing'),
  });
  const incompleteIr = await buildCapturePcbIrV1(incomplete, await targetForSnapshot(incomplete));
  const incompleteComponent = incompleteIr.project.boards[0].components[0];
  assert.equal(incompleteComponent.device_identity.status, 'unknown');
  assert.equal(incompleteComponent.footprint_identity.status, 'unknown');
  assert.equal(incompleteIr.project.devices.length, 0);
  assert.equal(incompleteIr.project.footprints.length, 0);
  const incompleteValidation = runPythonIrValidator(incompleteIr);
  assert.ifError(incompleteValidation.error);
  assert.equal(incompleteValidation.status, 0, incompleteValidation.stderr);
  assert.deepEqual(JSON.parse(incompleteValidation.stdout), []);
});

test('PCB-IR maps observed library footprint pads to their mil local frame without inferring instance bindings', async () => {
  const snapshot = captureSnapshot('pcb');
  Object.assign(snapshot.details.components[0], {
    footprintLibraryUuid: observed('footprint-lib'), footprintUuid: observed('footprint-456'),
  });
  snapshot.details.footprints = [{
    libraryUuid: observed('footprint-lib'), uuid: observed('footprint-456'),
    geometry: observed({ uuid: observed('footprint-456'), pads: observed([{
      padId: observed('library-pad-a'), padNumber: observed('A1'), shape: observed('ELLIPSE'),
      type: observed('NORMAL'), plated: observed(true), x: observed(25), y: observed(-50),
      rotation: observed(90), width: observed(40), height: observed(20),
      layerIds: observed([1, 4]), holeType: observed('SLOT'),
      slotSize: observed({ length: 15.5, width: 2.5 }), holeDiameter: unknown('property_missing:holeDiameter'),
      bbox: observed({ minX: 5, minY: -60, maxX: 45, maxY: -40 }),
    }]) }),
  }];

  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const footprint = ir.project.footprints[0];
  assert.equal(footprint.coverage.pads.status, 'complete');
  assert.equal(footprint.pads[0].pad_number.value, 'A1');
  assert.equal(footprint.pads[0].shape.kind.value, 'ellipse');
  assert.deepEqual(footprint.pads[0].shape.width, {
    status: 'observed', value: { value: '40', unit: 'mil' },
    evidence_refs: [expectedEvidenceReference(target, '/details/footprints/0/geometry/value/pads/0/width')],
    limitation_codes: [],
  });
  assert.deepEqual(footprint.pads[0].shape.height, {
    status: 'observed', value: { value: '20', unit: 'mil' },
    evidence_refs: [expectedEvidenceReference(target, '/details/footprints/0/geometry/value/pads/0/height')],
    limitation_codes: [],
  });
  assert.deepEqual(footprint.pads[0].local_position.value, {
    x: { value: '25', unit: 'mil' }, y: { value: '-50', unit: 'mil' },
    frame_id: footprint.local_frame_id.value,
  });
  const localFrame = ir.project.boards[0].frames.find(frame => frame.frame_id === footprint.local_frame_id.value);
  assert.ok(localFrame);
  assert.equal(localFrame.kind, 'footprint_local');
  assert.equal(localFrame.unit, 'mil');
  assert.equal(footprint.pads[0].local_angle_degrees.status, 'unknown');
  assert.equal(footprint.pads[0].layer_ids.status, 'unknown');
  assert.deepEqual(footprint.pads[0].shape.opaque_payload.value.native_geometry_fields, {
    shape: { status: 'observed', value: 'ELLIPSE' },
    holeType: { status: 'observed', value: 'SLOT' },
    slotSize: { status: 'observed', value: { length: '15.5', width: '2.5' } },
    layerIds: { status: 'observed', value: [1, 4] },
    bbox: { status: 'observed', value: { minX: 5, minY: -60, maxX: 45, maxY: -40 },
      limitation_codes: ['native_bbox_frame_not_projected'] },
  });
  assert.equal(footprint.pads[0].net_id.status, 'unknown');
  assert.equal(ir.project.boards[0].bindings.length, 0);

  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);

  const unavailable = captureSnapshot('pcb');
  Object.assign(unavailable.details.components[0], {
    footprintLibraryUuid: observed('footprint-lib'), footprintUuid: observed('footprint-456'),
  });
  unavailable.details.footprints = [{
    libraryUuid: observed('footprint-lib'), uuid: observed('footprint-456'),
    geometry: unknown('footprint_geometry_unavailable'),
  }];
  const unavailableIr = await buildCapturePcbIrV1(unavailable, await targetForSnapshot(unavailable));
  assert.deepEqual(unavailableIr.project.footprints[0].pads, []);
  assert.equal(unavailableIr.project.footprints[0].local_frame_id.status, 'unknown');
  assert.equal(unavailableIr.project.footprints[0].coverage.pads.status, 'unknown');
  const unavailableValidation = runPythonIrValidator(unavailableIr);
  assert.ifError(unavailableValidation.error);
  assert.equal(unavailableValidation.status, 0, unavailableValidation.stderr);
  assert.deepEqual(JSON.parse(unavailableValidation.stdout), []);
});

test('physical stackup projection preserves API rows, field evidence and unknown units', async () => {
  const makeLayer = (layerId, layerName, zIndex, permittivity = observed(4.2), lossTangent = observed(0.02)) => ({
    layerId, layerName: observed(layerName), layerType: observed('SIGNAL'), kind: observed('copper'),
    material: observed('Copper'), thickness: observed(0.035), permittivity,
    lossTangent, isKeepIsland: observed(false), zIndex: observed(zIndex),
  });
  const snapshot = captureSnapshot('pcb');
  snapshot.details.stackup = observed({
    totalThickness: observed(1.6), unit: observed('mm'),
    layers: observed([
      makeLayer(observed(1), 'Top', 0),
      makeLayer(observed(3), 'Core', 1, observed('4.2'), observed('0.02')),
      makeLayer(observed(4), 'Bottom', 2,
        unknown('permittivity_not_returned'), unknown('loss_tangent_not_returned')),
      makeLayer(observed(99), 'Type check', 3, observed(false), observed(null)),
    ]),
  });
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];
  const stackup = board.physical_stackup.value;

  assert.equal(board.coverage.stackup.status, 'unknown');
  assert.deepEqual(board.coverage.physical_stackup, { status: 'complete', expected: 4, observed: 4, omitted_reason: null });
  assert.deepEqual(stackup.total_thickness.value, { value: '1.6', unit: 'mm' });
  assert.equal(stackup.raw_total_thickness.value, '1.6');
  assert.equal(stackup.raw_total_thickness_type.value, 'number');
  assert.deepEqual(stackup.layers.map(layer => layer.array_index), [0, 1, 2, 3]);
  assert.deepEqual(stackup.layers.map(layer => layer.native_layer_id.value ?? null),
    ['1', '3', '4', '99']);
  assert.deepEqual(stackup.layers.map(layer => layer.editor_layer_match_status),
    ['candidate', 'candidate', 'candidate', 'missing']);
  assert.equal(stackup.layers[0].editor_layer_id_candidate.status, 'candidate');
  assert.equal(stackup.layers[0].editor_layer_id_candidate.value, 1,
    'The candidate retains the raw editor-layer ID type.');
  assert.ok(stackup.layers[0].editor_layer_id_candidate.limitation_codes.includes('layer_id_namespace_unconfirmed'));
  assert.deepEqual(stackup.layers[0].editor_layer_id_candidate.evidence_refs.map(ref => ref.field_path), [
    '/details/stackup/value/layers/0/layerId', '/details/layers/0/id',
  ]);
  assert.equal(stackup.layers[3].editor_layer_id_candidate.status, 'unknown');
  assert.equal(stackup.layers[3].editor_layer_id_candidate.limitation_codes[0], 'editor_layer_id_candidate_not_found');
  assert.equal(stackup.layers[2].native_layer_id.evidence_refs[0].field_path,
    '/details/stackup/value/layers/2/layerId');
  assert.deepEqual(stackup.layers[0].thickness.value, { value: '0.035', unit: 'mm' });
  assert.equal(stackup.layers[0].raw_thickness_type.value, 'number');
  assert.deepEqual(stackup.layers[0].permittivity.value, '4.2');
  assert.deepEqual(stackup.layers[0].raw_permittivity_type.value, 'number');
  assert.deepEqual(stackup.layers[0].raw_loss_tangent_type.value, 'number');
  assert.deepEqual(stackup.layers[1].raw_permittivity_type.value, 'string');
  assert.deepEqual(stackup.layers[1].raw_loss_tangent_type.value, 'string');
  assert.equal(stackup.layers[2].raw_permittivity_type.status, 'unknown');
  assert.equal(stackup.layers[2].raw_loss_tangent_type.status, 'unknown');
  assert.equal(stackup.layers[3].raw_permittivity_type.value, 'boolean');
  assert.equal(stackup.layers[3].raw_loss_tangent_type.value, 'null');
  assert.equal(stackup.layers[3].permittivity.status, 'unknown');
  assert.equal(stackup.layers[3].loss_tangent.status, 'unknown');
  assert.deepEqual(stackup.layers[0].evidence_refs[0].field_path, '/details/stackup/value/layers/0');
  assert.deepEqual(stackup.layers[0].thickness.evidence_refs[0].field_path,
    '/details/stackup/value/layers/0/thickness');

  const knownUnitValidation = runPythonIrValidator(ir);
  assert.ifError(knownUnitValidation.error);
  assert.equal(knownUnitValidation.status, 0, knownUnitValidation.stderr);
  assert.equal(JSON.parse(knownUnitValidation.stdout).some(item => item.level === 'error'), false);

  const incompleteStackup = captureSnapshot('pcb');
  incompleteStackup.details.stackup = observed({
    totalThickness: observed(1.6), unit: observed('mm'),
    layers: observed([makeLayer(observed(1), 'Top', 0), makeLayer(unknown('native_id_missing'), 'Bottom', 1)]),
  });
  const incompleteIr = await buildCapturePcbIrV1(incompleteStackup, await targetForSnapshot(incompleteStackup));
  assert.ok(incompleteIr.project.boards[0].physical_stackup.value.layers.every(layer =>
    layer.editor_layer_match_status === 'unknown' && layer.editor_layer_id_candidate.status === 'unknown'));

  snapshot.details.stackup.value.unit = observed('ft');
  const unknownUnitIr = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const unknownUnitStackup = unknownUnitIr.project.boards[0].physical_stackup.value;
  assert.equal(unknownUnitStackup.raw_unit.value, 'ft');
  assert.equal(unknownUnitStackup.total_thickness.status, 'unknown');
  assert.equal(unknownUnitStackup.layers[0].thickness.status, 'unknown');
  assert.equal(unknownUnitStackup.layers[0].raw_thickness.value, '0.035');
  const unknownUnitValidation = runPythonIrValidator(unknownUnitIr);
  assert.ifError(unknownUnitValidation.error);
  assert.equal(unknownUnitValidation.status, 0, unknownUnitValidation.stderr);
  assert.equal(JSON.parse(unknownUnitValidation.stdout).some(item => item.level === 'error'), false);
});

test('constraint coverage remains partial when region identities do not match the inventory', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.statistics.constraintRegions = observed({ count: 2, scope: 'current_pcb_document' });
  snapshot.details.constraintRegions.push({
    ...snapshot.details.constraintRegions[0], primitiveId: observed('region-1'),
  });
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];

  assert.equal(board.constraints.length, 0);
  assert.deepEqual(board.coverage.constraints, {
    status: 'partial', expected: 2, observed: 0, omitted_reason: 'constraint_region_identity_incomplete',
  });
  const validation = runPythonIrValidator(ir);
  assert.ifError(validation.error);
  assert.equal(validation.status, 0, validation.stderr);
});

test('schematic differential-pair class flows from capture into PCB-IR with field evidence', async () => {
  for (const [value, expectedCapture] of [
    ['USB_FS', observed('USB_FS')],
    [undefined, unknown('differential_pair_class_not_observed')],
  ]) {
    const snapshot = await captureCurrentScope(schematicCaptureApi(value));
    assert.equal(snapshot.status, 'observed');
    assert.deepEqual(snapshot.details.pins[0].differentialPairClass, expectedCapture);

    const target = await targetForSnapshot(snapshot);
    const ir = await buildCapturePcbIrV1(snapshot, target);
    const pin = ir.project.schematics[0].pages[0].components[0].pins[0];
    const fieldEvidence = {
      ...expectedEvidenceReference(target, '/details/pins/0/differentialPairClass'),
      native_document: { adapter_id: 'lceda', document_type: 'schematic_page', native_id: 'page-1' },
    };
    if (value === undefined) {
      assert.deepEqual(pin.differential_pair_class, {
        status: 'unknown', evidence_refs: [fieldEvidence],
        limitation_codes: ['differential_pair_class_not_observed'],
      });
    } else {
      assert.deepEqual(pin.differential_pair_class, {
        status: 'observed', value, evidence_refs: [fieldEvidence], limitation_codes: [],
      });
    }
  }
});

test('PCB differential-pair inventory stays complete only with unique Net mappings', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.statistics.differentialPairs = observed({ count: 0, scope: 'current_pcb_document' });
  snapshot.details.differentialPairs = [];
  const emptyIr = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const emptyBoard = emptyIr.project.boards[0];
  assert.deepEqual(emptyBoard.differential_pairs, []);
  assert.deepEqual(emptyBoard.coverage.differential_pairs, { status: 'complete', expected: 0, observed: 0 });

  snapshot.statistics.differentialPairs = observed({ count: 1, scope: 'current_pcb_document' });
  snapshot.details.differentialPairs = [{ name: 'USB', positiveNet: 'GND', negativeNet: 'CLK' }];
  const incompleteIr = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  assert.equal(incompleteIr.project.boards[0].coverage.differential_pairs.status, 'partial');
  assert.equal(incompleteIr.project.boards[0].differential_pairs[0].positive_net_id.status, 'observed');
  assert.equal(incompleteIr.project.boards[0].differential_pairs[0].negative_net_id.status, 'unknown');

  snapshot.details.nets = [{ name: observed('GND'), length: unknown('length_not_read') },
    { name: observed('CLK'), length: unknown('length_not_read') }];
  const mappedIr = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const mappedBoard = mappedIr.project.boards[0];
  assert.deepEqual(mappedBoard.coverage.differential_pairs, { status: 'complete', expected: 1, observed: 1 });
  assert.equal(mappedBoard.differential_pairs[0].positive_net_id.value.net_id, 'net:GND');
  assert.equal(mappedBoard.differential_pairs[0].negative_net_id.value.net_id, 'net:CLK');
});

test('PCB-IR preserves explicit Net-class membership without inventing rule dimensions', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.statistics.netClasses = observed({ count: 1, memberCount: 1,
    scope: 'current_pcb_document_explicit_classes' });
  snapshot.details.netClasses = [{ name: 'POWER', nets: ['GND'] }];
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const net = ir.project.boards[0].nets.find(row => row.net_id === 'net:GND');
  assert.deepEqual(net.explicit_net_class_names.value, ['POWER']);
  assert.equal(net.explicit_net_class_names.status, 'derived');
  assert.ok(net.explicit_net_class_names.evidence_refs.some(ref => ref.field_path.endsWith('/netClasses/0/nets')));
  assert.ok(net.explicit_net_class_names.evidence_refs.some(ref => ref.field_path.endsWith('/nets/0/name')));
  const validation = runPythonIrValidator(ir);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);

  snapshot.statistics.netClasses = observed({ count: 0, memberCount: 0,
    scope: 'current_pcb_document_explicit_classes' });
  snapshot.details.netClasses = [];
  const noExplicitClasses = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const unlistedNet = noExplicitClasses.project.boards[0].nets.find(row => row.net_id === 'net:GND');
  assert.deepEqual(unlistedNet.explicit_net_class_names.value, []);
  assert.match(unlistedNet.explicit_net_class_names.limitation_codes[0], /default_class/);
  assert.equal(Object.hasOwn(unlistedNet, 'trace_width_mm'), false);
  assert.equal(Object.hasOwn(unlistedNet, 'clearance_mm'), false);
});

test('PCB-IR rejects sparse or unmatched Net-class membership evidence', async () => {
  const sparseMembers = [];
  sparseMembers.length = 2;
  sparseMembers[1] = 'GND';
  const sparseSnapshot = captureSnapshot('pcb');
  sparseSnapshot.statistics.netClasses = observed({ count: 1, memberCount: 2,
    scope: 'current_pcb_document_explicit_classes' });
  sparseSnapshot.details.netClasses = [{ name: 'POWER', nets: sparseMembers }];
  const sparseIr = await buildCapturePcbIrV1(sparseSnapshot, await targetForSnapshot(sparseSnapshot));
  const sparseNet = sparseIr.project.boards[0].nets.find(row => row.net_id === 'net:GND');
  assert.equal(sparseNet.explicit_net_class_names.status, 'unknown');
  assert.equal(sparseNet.explicit_net_class_names.limitation_codes[0], 'net_class_inventory_invalid');

  const unmatchedSnapshot = captureSnapshot('pcb');
  unmatchedSnapshot.statistics.netClasses = observed({ count: 1, memberCount: 1,
    scope: 'current_pcb_document_explicit_classes' });
  unmatchedSnapshot.details.netClasses = [{ name: 'POWER', nets: ['MISSING'] }];
  const unmatchedIr = await buildCapturePcbIrV1(unmatchedSnapshot, await targetForSnapshot(unmatchedSnapshot));
  const unmatchedNet = unmatchedIr.project.boards[0].nets.find(row => row.net_id === 'net:GND');
  assert.equal(unmatchedNet.explicit_net_class_names.status, 'unknown');
  assert.equal(unmatchedNet.explicit_net_class_names.limitation_codes[0], 'net_class_member_not_uniquely_mapped');
});

test('PCB-IR retains hierarchical Net-rule references without converting them to dimensions', async () => {
  const snapshot = captureSnapshot('pcb');
  const sourceFields = selections => Object.fromEntries([
    ['safe_spacing', 'Safe Spacing'], ['track', 'Track'], ['via_size', 'Via Size'],
    ['copper_zone', 'Copper Zone'], ['plane_zone', 'Plane Zone'],
    ['blind_buried_via', 'Blind/Buried Via'], ['net_length_range', 'Net Length Range'],
    ['solder_mask_expansion', 'Solder Mask Expansion'], ['paste_mask_expansion', 'Paste Mask Expansion'],
  ].map(([key]) => [key, observed(selections[key] ?? { kind: 'unset', name: null })]));
  snapshot.statistics.netRules = observed({ count: 2, classCount: 1, netCount: 1, memberCount: 1,
    unrecognizedFieldCount: 0, unsupportedFieldCount: 0, missingFieldCount: 0,
    configurationName: observed('Panel Rules'), coverage: 'complete',
    scope: 'current_pcb_document_named_rule_references' });
  snapshot.details.netRules = [
    { sourceIndex: 0, type: 'netClass', name: 'POWER',
      fields: sourceFields({ track: { kind: 'configured', name: 'WideTracks' } }),
      sub: [{ sourceIndex: 0, name: 'GND', fields: sourceFields({ via_size: { kind: 'default', name: null } }),
        unrecognizedFieldNames: [], unsupportedFieldCount: 0 }],
      unrecognizedFieldNames: [], unsupportedFieldCount: 0, memberCount: 1 },
    { sourceIndex: 1, type: 'net', name: 'GND',
      fields: sourceFields({ track: { kind: 'configured', name: 'SmallTracks' } }), sub: [],
      unrecognizedFieldNames: [], unsupportedFieldCount: 0, memberCount: 0 },
  ];
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const capture = ir.project.boards[0].net_rule_capture;
  assert.equal(capture.status, 'derived');
  assert.equal(capture.value.records[0].scope, 'net_class');
  assert.equal(capture.value.records[0].fields.track.value.kind, 'configured');
  assert.equal(capture.value.records[0].fields.track.value.name, 'WideTracks');
  assert.equal(capture.value.records[0].sub[0].net_identity.value.native_id, 'GND');
  assert.equal(capture.value.records[0].sub[0].fields.via_size.value.kind, 'default');
  assert.equal(capture.value.records[1].net_identity.value.native_id, 'GND');
  assert.equal(Object.hasOwn(capture.value.records[0].fields.track.value, 'width_mm'), false);
  assert.equal(capture.value.coverage.status, 'complete');
  assert.equal(capture.value.configuration_name.value, 'Panel Rules');
  const validation = runPythonIrValidator(ir);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);
  const invalidIr = structuredClone(ir);
  invalidIr.project.boards[0].net_rule_capture.value.records[0].fields.track.value.name = null;
  invalidIr.payload_sha256 = await sha256Hex(canonicalJson(invalidIr.project));
  const invalidValidation = runPythonIrValidator(invalidIr, false);
  assert.equal(invalidValidation.status, 0, invalidValidation.stderr);
  assert.ok(JSON.parse(invalidValidation.stdout).some(item => item.code === 'net_rule_selection_invalid'));
});

test('PCB-IR keeps captured routing dimensions but marks incomplete global rules partial', async () => {
  const snapshot = captureSnapshot('pcb');
  const numeric = value => ({ status: 'observed', value: { value, unit: 'mm', sources: ['explicit-rule'],
    conversion: 'explicit_or_internal_unit_normalized' }, evidence_refs: [], limitation_codes: [] });
  const missing = reason => ({ status: 'unknown', value: null, evidence_refs: [], limitation_codes: [reason] });
  snapshot.statistics.routingRuleFacts = { status: 'observed', value: {
    trace_width_mm: numeric('0.2'), clearance_mm: missing('safe_spacing_not_resolved'),
    via_diameter_mm: numeric('0.6'), via_clearance_mm: missing('via_clearance_not_resolved'),
  }, evidence_refs: [], limitation_codes: [] };
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const board = ir.project.boards[0];
  assert.ok(board.constraints.some(row => row.constraint_id === 'captured:trace_width_mm'));
  assert.ok(board.constraints.some(row => row.constraint_id === 'captured:via_diameter_mm'));
  assert.equal(board.coverage.constraints.status, 'partial');
  assert.equal(board.coverage.constraints.omitted_reason, 'global_routing_rule_facts_incomplete');
  const validation = runPythonIrValidator(ir);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);

  const perNetSnapshot = captureSnapshot('pcb');
  perNetSnapshot.statistics.routingRuleFacts = { status: 'observed', value: {
    trace_width_mm: missing('net_specific_widths'), clearance_mm: missing('net_specific_clearances'),
    via_diameter_mm: missing('net_specific_via_sizes'), via_clearance_mm: missing('net_specific_via_clearances'),
    via_drill_mm: missing('net_specific_via_drills'),
    per_net: { GND: { trace_width_mm: numeric('0.18'), clearance_mm: numeric('0.35'),
      via_diameter_mm: numeric('0.6'), via_clearance_mm: numeric('0.3'), via_drill_mm: numeric('0.25') } },
  }, evidence_refs: [], limitation_codes: [] };
  const perNetIr = await buildCapturePcbIrV1(perNetSnapshot, await targetForSnapshot(perNetSnapshot));
  const perNetBoard = perNetIr.project.boards[0];
  const perNetWidth = perNetBoard.constraints.find(row => row.constraint_id === 'captured:net:GND:trace_width_mm');
  const perNetClearance = perNetBoard.constraints.find(row => row.constraint_id === 'captured:net:GND:clearance_mm');
  const perNetViaDiameter = perNetBoard.constraints.find(row => row.constraint_id === 'captured:net:GND:via_diameter_mm');
  const perNetViaClearance = perNetBoard.constraints.find(row => row.constraint_id === 'captured:net:GND:via_clearance_mm');
  const perNetViaDrill = perNetBoard.constraints.find(row => row.constraint_id === 'captured:net:GND:via_drill_mm');
  assert.equal(perNetWidth?.applicability?.value, 'net:GND');
  assert.equal(perNetWidth?.value?.value?.value, '0.18');
  assert.equal(perNetClearance?.applicability?.value, 'net:GND');
  assert.equal(perNetClearance?.value?.value?.value, '0.35');
  assert.equal(perNetViaDiameter?.value?.value?.value, '0.6');
  assert.equal(perNetViaClearance?.value?.value?.value, '0.3');
  assert.equal(perNetViaDrill?.value?.value?.value, '0.25');
  assert.equal(perNetBoard.coverage.constraints.status, 'complete');
  const perNetValidation = runPythonIrValidator(perNetIr);
  assert.equal(perNetValidation.status, 0, perNetValidation.stderr);
  assert.deepEqual(JSON.parse(perNetValidation.stdout), []);

  const completeSnapshot = captureSnapshot('pcb');
  completeSnapshot.statistics.routingRuleFacts = { status: 'observed', value: {
    trace_width_mm: numeric('0.2'), clearance_mm: numeric('0.25'),
    via_diameter_mm: numeric('0.6'), via_clearance_mm: numeric('0.3'),
    via_drill_mm: numeric('0.25'),
    edge_clearance_mm: numeric('0.45'),
  }, evidence_refs: [], limitation_codes: [] };
  const completeIr = await buildCapturePcbIrV1(completeSnapshot, await targetForSnapshot(completeSnapshot));
  const completeBoard = completeIr.project.boards[0];
  assert.equal(completeBoard.constraints.filter(row => row.constraint_id.startsWith('captured:')).length, 6);
  assert.equal(completeBoard.constraints.find(row => row.constraint_id === 'captured:via_clearance_mm')?.kind?.value,
    'via');
  assert.equal(completeBoard.constraints.find(row => row.constraint_id === 'captured:via_drill_mm')?.kind?.value,
    'via');
  assert.equal(completeBoard.constraints.find(row => row.constraint_id === 'captured:edge_clearance_mm')?.kind?.value,
    'mechanical');
  assert.equal(completeBoard.coverage.constraints.status, 'complete');
  const completeValidation = runPythonIrValidator(completeIr);
  assert.equal(completeValidation.status, 0, completeValidation.stderr);
  assert.deepEqual(JSON.parse(completeValidation.stdout), []);
  const extractedViaClearance = runPythonRoutingConstraintExtraction(completeIr);
  assert.equal(extractedViaClearance.status, 0, extractedViaClearance.stderr);
  assert.deepEqual(JSON.parse(extractedViaClearance.stdout), {
    via_clearance_mm: {
      status: 'observed', value: '0.3', unit: 'mm', source_ids: ['captured:via_clearance_mm'],
      evidence_paths: ['/statistics/routingRuleFacts/via_clearance_mm'],
    },
    via_drill_mm: {
      status: 'observed', value: '0.25', unit: 'mm', source_ids: ['captured:via_drill_mm'],
      evidence_paths: ['/statistics/routingRuleFacts/via_drill_mm'],
    },
    edge_clearance_mm: {
      status: 'observed', value: '0.45', unit: 'mm', source_ids: ['captured:edge_clearance_mm'],
      evidence_paths: ['/statistics/routingRuleFacts/edge_clearance_mm'],
    },
  });
});

test('captured multilayer width drives offline candidate review and dry-run, while unknown width blocks routing', async () => {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.components.push({ ...snapshot.details.components[0],
    primitiveId: observed('component-2'), designator: observed('U2') });
  snapshot.details.components.forEach(component => { component.primitiveLock = observed(false); });
  snapshot.statistics.components = observed({ count: 2, scope: 'current_pcb_document' });
  snapshot.details.nets[0].name = observed('N1');
  snapshot.details.layers[0].name = observed('F.Cu');
  const numeric = (value, selection = undefined) => ({ status: 'observed', value: { value, unit: 'mm',
    sources: ['synthetic-layer-rule'], conversion: 'explicit_api_unit_normalized', ...(selection ? { selection } : {}) },
    evidence_refs: [], limitation_codes: [] });
  snapshot.statistics.routingRuleFacts = { status: 'observed', value: {
    trace_width_mm: numeric('0.25', 'maximum_layer_default_within_all_layer_bounds'),
    clearance_mm: numeric('0.10'), via_diameter_mm: numeric('0.60'),
    via_clearance_mm: numeric('0.10'), via_drill_mm: numeric('0.25'), edge_clearance_mm: numeric('0.30'),
  }, evidence_refs: [], limitation_codes: [] };
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];
  const widthFact = board.constraints.find(row => row.constraint_id === 'captured:trace_width_mm');
  assert.equal(widthFact?.value?.value?.value, '0.25');
  assert.equal(board.coverage.constraints.status, 'complete');
  const capturedRules = Object.fromEntries(board.constraints.flatMap(row => {
    const parameter = row.value?.value?.parameter;
    const value = row.value?.value?.value;
    return ['trace_width_mm', 'clearance_mm', 'via_diameter_mm', 'via_clearance_mm',
      'via_drill_mm', 'edge_clearance_mm'].includes(parameter) && typeof value === 'string'
      ? [[parameter, value]] : [];
  }));
  const run = runPythonAutodesignFromCapturedRules({ rules: capturedRules,
    constraint_coverage: board.coverage.constraints });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.status, 'candidate');
  assert.equal(result.selected.routing.independent_verification.status, 'pass');
  assert.ok(result.selected.operations.filter(row => row.type === 'track.create').every(row => row.width_mm === '0.25'));
  const active = { taskId: 'multilayer-width-flow', taskType: 'design.autoplan', status: 'succeeded', target };
  const candidateAudit = buildCandidateReviewAudit({ active, result, currentTarget: target, resultTaskId: active.taskId });
  assert.equal(candidateAudit.eligible, true, JSON.stringify(candidateAudit));
  assert.equal(candidateAudit.trace_width_review.nets.length, 1);
  assert.equal(candidateAudit.trace_width_review.nets[0].adopted_mm, '0.25');
  const plan = await buildDesignApplyPlan({ result, target, snapshot,
    netNames: new Map([['net-1', 'N1']]), layerIds: new Map([['F.Cu', 1]]),
    planMetadata: { candidate_audit: candidateAudit } });
  const dryRun = await serializeDesignApplyPlanDryRun({ plan, active, currentTarget: target,
    resultTaskId: active.taskId, selectedCandidateId: result.selected.placement_candidate_id,
    candidateAudit, netlistGateReady: true });
  assert.equal(dryRun.status, 'ready', JSON.stringify(dryRun));
  const envelope = JSON.parse(dryRun.json);
  assert.equal(envelope.mode, 'offline_review_only');
  assert.equal(envelope.native_write_performed, false);
  assert.equal(envelope.candidate_review.trace_width_review.nets[0].adopted_mm, '0.25');

  const incompleteSnapshot = structuredClone(snapshot);
  incompleteSnapshot.statistics.routingRuleFacts.value.trace_width_mm = unknown('track_layer_bounds_incomplete');
  const incompleteTarget = await targetForSnapshot(incompleteSnapshot);
  const incompleteIr = await buildCapturePcbIrV1(incompleteSnapshot, incompleteTarget);
  const incompleteBoard = incompleteIr.project.boards[0];
  assert.equal(incompleteBoard.coverage.constraints.status, 'partial');
  const incompleteRules = Object.fromEntries(incompleteBoard.constraints.flatMap(row => {
    const parameter = row.value?.value?.parameter;
    const value = row.value?.value?.value;
    return ['trace_width_mm', 'clearance_mm', 'via_diameter_mm', 'via_clearance_mm',
      'via_drill_mm', 'edge_clearance_mm'].includes(parameter) && typeof value === 'string'
      ? [[parameter, value]] : [];
  }));
  const blocked = runPythonAutodesignFromCapturedRules({ rules: incompleteRules,
    constraint_coverage: incompleteBoard.coverage.constraints });
  assert.ifError(blocked.error);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).error, 'autodesign_ir_global_rules_incomplete');
});

test('PCB-IR rule-name mapping fails closed when captured board Net names are ambiguous', async () => {
  const snapshot = captureSnapshot('pcb');
  const allUnknownFields = Object.fromEntries([
    'safe_spacing', 'track', 'via_size', 'copper_zone', 'plane_zone', 'blind_buried_via',
    'net_length_range', 'solder_mask_expansion', 'paste_mask_expansion',
  ].map(key => [key, unknown('rule_field_not_returned')]));
  snapshot.statistics.netRules = observed({ count: 1, classCount: 0, netCount: 1, memberCount: 0,
    unrecognizedFieldCount: 0, unsupportedFieldCount: 0, missingFieldCount: 9,
    coverage: 'partial', scope: 'current_pcb_document_named_rule_references' });
  snapshot.details.netRules = [{ sourceIndex: 0, type: 'net', name: 'GND', fields: allUnknownFields, sub: [],
    unrecognizedFieldNames: [], unsupportedFieldCount: 0, memberCount: 0 }];
  snapshot.details.nets.push({ name: observed('GND'), length: unknown('length_not_read') });
  const ir = await buildCapturePcbIrV1(snapshot, await targetForSnapshot(snapshot));
  const capture = ir.project.boards[0].net_rule_capture;
  assert.equal(capture.value.records[0].net_identity.status, 'unknown');
  assert.equal(capture.value.records[0].net_identity.limitation_codes[0], 'net_rule_name_not_uniquely_mapped');
  assert.equal(capture.value.coverage.status, 'partial');
});

test('unobserved schematic pin nets stay unknown and mark net coverage partial', async () => {
  const snapshot = captureSnapshot('schematic');
  snapshot.details.pins[0].net = unknown('schematic_pin_net_match_incomplete');
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const board = ir.project.boards[0];
  const pin = ir.project.schematics[0].pages[0].components[0].pins[0];

  assert.equal(pin.net_id.status, 'unknown');
  assert.equal(board.coverage.nets.status, 'partial');
  assert.equal(board.coverage.nets.omitted_reason, 'schematic_pin_net_mapping_or_board_membership_incomplete');
  const validation = runPythonIrValidator(ir);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);
});

test('missing schematic pin rows cannot produce complete pin coverage', async () => {
  const snapshot = captureSnapshot('schematic');
  snapshot.details.pins = [];
  const target = await targetForSnapshot(snapshot);
  const ir = await buildCapturePcbIrV1(snapshot, target);
  const page = ir.project.schematics[0].pages[0];
  assert.equal(page.components[0].coverage.pins.status, 'partial');
  assert.equal(page.coverage.components.status, 'complete');
  const validation = runPythonIrValidator(ir);
  assert.equal(validation.status, 0, validation.stderr);
  assert.deepEqual(JSON.parse(validation.stdout), []);
});

test('task submission refreshes identity, preserves a stable task ID, and supports cancellation', async () => {
  const shown = captureSnapshot('pcb');
  const submitted = [];
  const calls = [];
  const persisted = [];
  const store = {
    async load() { return persisted.at(-1) ?? null; },
    async save(task) { calls.push('reserve'); persisted.push(structuredClone(task)); },
  };
  let nextStatus;
  const kernel = {
    connected: true,
    async submitTask(type, input, target, _deadlineMs, taskId) {
      calls.push('submit');
      submitted.push({ type, input, target, taskId });
      return { taskId, status: 'accepted', requestSha256: 'a'.repeat(64) };
    },
    async getTaskStatus(taskId, _target, afterSequence) {
      assert.equal(afterSequence, 0);
      return nextStatus;
    },
    async cancelTask(taskId, _target) { return { task_id: taskId, status: 'cancel_requested' }; },
  };
  const updates = [];
  const fresh = captureSnapshot('pcb');
  const previewed = [];
  const controller = new ModelValidationTasks({
    capture: async () => fresh, getKernel: () => kernel, store, onUpdate: value => updates.push(value),
    onModelSubmitted: (model, snapshot) => {
      assert.equal(controller.active.status, 'accepted');
      previewed.push({ model, snapshot });
    },
  });
  const active = await controller.submit(shown);
  assert.equal(submitted.length, 1);
  assert.equal(previewed.length, 1);
  assert.strictEqual(previewed[0].model, submitted[0].input);
  assert.strictEqual(previewed[0].snapshot, fresh);
  assert.equal(submitted[0].type, 'model.validate');
  assert.equal(submitted[0].taskId, active.taskId);
  assert.equal(active.target.target_sha256, submitted[0].target.target_sha256);
  assert.equal(active.status, 'accepted');
  assert.match(active.inputSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(calls.slice(0, 2), ['reserve', 'submit']);
  assert.deepEqual(Object.keys(persisted[0]).sort(), ['status', 'target', 'taskId', 'taskType']);
  assert.equal(persisted[0].taskId, active.taskId);
  assert.deepEqual(persisted[0].target, active.target);
  assert.equal(persisted[0].status, 'submitting');
  assert.equal(persisted[0].taskType, 'model.validate');
  assert.equal(JSON.stringify(persisted[0]).includes('components'), false);

  const validationResult = { valid: true, schema_id: 'pcb-agent-project-ir/1', schema_version: '1', diagnostics: [], diagnostic_count: 0 };
  nextStatus = {
    task_id: active.taskId, status: 'succeeded',
    events: [{ protocol: 'pcb-agent-ipc/1', kind: 'event', message_id: '00000000-0000-0000-0000-000000000011', task_id: active.taskId, sequence: 1, event_type: 'succeeded', occurred_at: '2026-12-08T12:00:00.000Z', payload: {} }],
    last_sequence: 1, result: validationResult, result_sha256: await sha256Hex(canonicalJson(validationResult)),
  };
  const completed = await controller.refresh();
  assert.equal(completed.status, 'succeeded');
  assert.deepEqual(completed.result.diagnostics, []);
  assert.equal(completed.lastSequence, 1);
  assert.equal(persisted.at(-1).taskId, active.taskId);
  assert.deepEqual(persisted.at(-1).target, active.target);
  assert.equal(persisted.at(-1).status, 'succeeded');

  const cancellable = await controller.submit(shown);
  assert.equal(cancellable.status, 'accepted');
  const cancelled = await controller.cancel();
  assert.equal(cancelled.status, 'cancel_requested');
  assert.equal(persisted.at(-1).taskId, cancellable.taskId);
  assert.equal(persisted.at(-1).status, 'cancel_requested');
  assert.equal(updates.at(-1).busy, false);
});

test('geometry task reuses fresh PCB target binding, durable task tracking, and result refresh', async () => {
  const displayed = captureSnapshot('pcb');
  const store = {
    saved: null,
    async load() { return structuredClone(this.saved); },
    async save(task) { this.saved = structuredClone(task); },
  };
  const input = {
    operation: 'relation', context: { board_id: 'board-1', frame_id: 'board', unit: 'mm' },
    precision: { quantum: '0.001', tolerance: '0', uncertainty: '0' },
    a: { kind: 'capsule', start: ['2', '5'], end: ['8', '5'], radius: '1' },
    b: { kind: 'polygon', outer: [['0', '0'], ['10', '0'], ['10', '10'], ['0', '10']], holes: [] },
  };
  let submitted;
  const kernel = {
    connected: true,
    async submitTask(type, taskInput, target, _deadline, taskId) {
      submitted = { type, taskInput, target, taskId };
      return { taskId, status: 'accepted', requestSha256: 'a'.repeat(64) };
    },
    async getTaskStatus(taskId) {
      const result = { relation: 'contains', reason: null, scope: 'geometry_only_not_drc' };
      return { task_id: taskId, status: 'succeeded', events: [], last_sequence: 0,
        result, result_sha256: await sha256Hex(canonicalJson(result)) };
    },
  };
  const controller = new ModelValidationTasks({ capture: async () => captureSnapshot('pcb'), getKernel: () => kernel, store,
    onModelSubmitted: () => assert.fail('Geometry input must not replace the submitted PCB-IR preview.') });
  const active = await controller.submitInput(displayed, 'geometry.evaluate', async (_fresh, target) => ({
    ...input, context: { ...input.context, board_id: target.board.native_id },
  }));
  assert.equal(submitted.type, 'geometry.evaluate');
  assert.deepEqual(submitted.taskInput, {
    ...input, context: { ...input.context, board_id: active.target.board.native_id },
  });
  assert.equal(submitted.taskId, active.taskId);
  assert.equal(submitted.target.target_sha256, active.target.target_sha256);
  assert.equal(store.saved.taskType, 'geometry.evaluate');
  const restored = new ModelValidationTasks({ capture: async () => displayed, getKernel: () => kernel, store });
  await restored.initialize();
  assert.equal(restored.active.taskType, 'geometry.evaluate');
  assert.equal(restored.active.status, 'outcome_unknown');
  const completed = await restored.refresh();
  assert.equal(completed.result.relation, 'contains');
  assert.equal(completed.result.scope, 'geometry_only_not_drc');
});

test('lost submission response restores the same task and queries without resubmitting', async () => {
  const values = new Map();
  const storage = {
    async getExtensionUserConfig(key) { return structuredClone(values.get(key)); },
    async setExtensionUserConfig(key, value) { values.set(key, structuredClone(value)); return true; },
  };
  const store = createStorageModelTaskStore(storage, 'model-task-recovery');
  let submitCount = 0;
  const firstKernel = {
    connected: true,
    async submitTask() { submitCount += 1; throw new Error('reply_lost'); },
  };
  const first = new ModelValidationTasks({ capture: async () => captureSnapshot('pcb'), getKernel: () => firstKernel, store });
  await assert.rejects(first.submit(captureSnapshot('pcb')), /reply_lost/);
  assert.equal(first.active.status, 'outcome_unknown');
  const saved = await store.load();
  const journal = values.get('model-task-recovery');
  assert.deepEqual(Object.keys(journal).sort(), ['schema_version', 'task']);
  assert.deepEqual(Object.keys(journal.task).sort(), ['status', 'target', 'taskId', 'taskType']);
  assert.equal(JSON.stringify(journal).includes('components'), false);

  let queried;
  const reconnectedKernel = {
    connected: true,
    async submitTask() { submitCount += 1; throw new Error('must_not_resubmit'); },
    async getTaskStatus(taskId, target, afterSequence) {
      queried = { taskId, target, afterSequence };
      return { task_id: taskId, status: 'running', events: [], last_sequence: 0 };
    },
  };
  const restored = new ModelValidationTasks({ capture: async () => captureSnapshot('pcb'), getKernel: () => reconnectedKernel, store });
  await restored.initialize();
  assert.equal(restored.active.status, 'outcome_unknown');
  assert.equal(restored.active.taskId, saved.taskId);
  assert.deepEqual(restored.active.target, saved.target);
  const status = await restored.refresh();
  assert.equal(status.status, 'running');
  assert.equal(queried.taskId, saved.taskId);
  assert.deepEqual(queried.target, saved.target);
  assert.equal(queried.afterSequence, 0);
  assert.equal(submitCount, 1);

  const prunedRegistry = new ModelValidationTasks({
    capture: async () => captureSnapshot('pcb'),
    getKernel: () => ({ connected: true, async getTaskStatus() { throw new Error('task_not_found'); } }),
    store,
  });
  await prunedRegistry.initialize();
  await assert.rejects(prunedRegistry.refresh(), /task_not_found/);
  assert.equal(prunedRegistry.active.status, 'outcome_unknown');
  await assert.rejects(prunedRegistry.submit(captureSnapshot('pcb')), /尚未确认结束/);
  assert.equal(submitCount, 1);
});

test('authenticated kernel rejection is persisted as terminal failure and permits a new task', async () => {
  const values = new Map();
  const storage = {
    async getExtensionUserConfig(key) { return structuredClone(values.get(key)); },
    async setExtensionUserConfig(key, value) { values.set(key, structuredClone(value)); return true; },
  };
  const store = createStorageModelTaskStore(storage, 'model-task-definitive-rejection');
  let submitCount = 0;
  let statusQueryCount = 0;
  const kernel = {
    connected: true,
    async submitTask(_type, _input, _target, _deadlineMs, taskId) {
      submitCount += 1;
      if (submitCount === 1) {
        const error = new Error('内核请求失败：service_not_ready');
        error.name = 'KernelResponseError';
        error.code = 'service_not_ready';
        throw error;
      }
      return { taskId, status: 'accepted', requestSha256: 'b'.repeat(64) };
    },
    async getTaskStatus() { statusQueryCount += 1; throw new Error('status_query_unexpected'); },
  };
  const controller = new ModelValidationTasks({ capture: async () => captureSnapshot('pcb'), getKernel: () => kernel, store });
  await assert.rejects(controller.submit(captureSnapshot('pcb')), /service_not_ready/);
  assert.equal(controller.active.status, 'failed');
  assert.deepEqual(controller.active.error, { code: 'service_not_ready' });
  const saved = await store.load();
  assert.equal(saved.taskId, controller.active.taskId);
  assert.equal(saved.status, 'failed');
  assert.deepEqual(saved.error, { code: 'service_not_ready' });

  const next = await controller.submit(captureSnapshot('pcb'));
  assert.equal(next.status, 'accepted');
  assert.notEqual(next.taskId, saved.taskId);
  assert.equal(submitCount, 2);
  assert.equal(statusQueryCount, 0);
});

test('task storage write failure prevents submission and malformed history is preserved', async () => {
  const values = new Map();
  const storage = {
    async getExtensionUserConfig(key) { return structuredClone(values.get(key)); },
    async setExtensionUserConfig() { return false; },
  };
  const store = createStorageModelTaskStore(storage, 'model-task-write-failure');
  let submitCount = 0;
  const kernel = { connected: true, async submitTask() { submitCount += 1; } };
  const controller = new ModelValidationTasks({ capture: async () => captureSnapshot('pcb'), getKernel: () => kernel, store });
  await assert.rejects(controller.submit(captureSnapshot('pcb')), /task_store_write_failed/);
  assert.equal(submitCount, 0);
  assert.equal(controller.active, null);

  values.set('model-task-write-failure', { schema_version: 'bad', task: null });
  const malformed = new ModelValidationTasks({ capture: async () => captureSnapshot('pcb'), getKernel: () => kernel, store });
  await malformed.initialize();
  assert.equal(malformed.storageAvailable, false);
  assert.match(malformed.storageError, /task_store_history_invalid/);
  await assert.rejects(malformed.submit(captureSnapshot('pcb')), /task_store_history_invalid/);
  assert.equal(submitCount, 0);
  assert.equal(values.get('model-task-write-failure').schema_version, 'bad');
});

test('submit refuses changed project, Board, or focus identity before sending any task', async () => {
  const displayed = captureSnapshot('pcb');
  const changed = captureSnapshot('pcb', { currentDocument: { status: 'observed', value: { uuid: 'another-pcb', documentType: 3, parentProjectUuid: 'project-1' } } });
  let captured = null;
  let submitCount = 0;
  const kernel = { connected: true, async submitTask() { submitCount += 1; } };
  const store = { async load() { return null; }, async save() {} };
  const controller = new ModelValidationTasks({ capture: async () => changed, getKernel: () => kernel, store, onCapture: value => { captured = value; } });
  await assert.rejects(controller.submit(displayed), /工程、Board 或焦点文档已变化/);
  assert.equal(captured, changed);
  assert.equal(submitCount, 0);
  assert.equal(controller.active, null);
});

test('task status rejects omitted events and invalid input sequence numbers', async () => {
  const taskId = '00000000-0000-0000-0000-000000000012';
  await assert.rejects(validateTaskStatus({
    task_id: taskId, status: 'running', events: [], last_sequence: 1,
  }, taskId, 0), /事件游标/);
  await assert.rejects(validateTaskStatus({
    task_id: taskId, status: 'running', events: [], last_sequence: 0, extra: true,
  }, taskId, 0), /字段/);
});
