import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deriveSessionKey, hmacSha256Hex, KernelConnection, responseAuthMac, targetForSnapshot } from './ipc.js';

class Element {
  constructor() {
    this.textContent = '';
    this.className = '';
    this.value = '';
    this.attributes = new Map();
    this.listeners = new Map();
    this.children = [];
    this.disabled = true;
  }

  addEventListener(type, handler) { this.listeners.set(type, handler); }
  async click() { await this.listeners.get('click')?.(); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  setAttribute(key, value) { this.attributes.set(key, value); }
  removeAttribute(key) { this.attributes.delete(key); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}

let importedPanel;
let panelNodes;

async function waitFor(predicate) {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Panel did not reach the expected state.');
}

test('authentication failure state callback immediately disables the real task controls', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const token = 'synthetic-panel-pairing-token-0123456789';
  let receive;
  let challenge;
  let sessionKey;
  let tamperTaskResponse = false;
  let responseCounter = 100;
  const storageValues = new Map();
  const emitResponse = async (request, status, result) => {
    const response = {
      protocol: 'pcb-agent-ipc/1', kind: 'response',
      message_id: `00000000-0000-0000-0000-${String(responseCounter++).padStart(12, '0')}`,
      in_reply_to: request.message_id, task_id: request.task_id, status, result, auth_mac: null,
    };
    if (sessionKey) response.auth_mac = await responseAuthMac(sessionKey, response);
    if (tamperTaskResponse && request.operation === 'task.submit') response.auth_mac = '0'.repeat(64);
    receive({ data: JSON.stringify(response) });
  };
  const api = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' }; } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project', schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return []; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return []; } },
    sys_Storage: {
      async getExtensionUserConfig(key) { return structuredClone(storageValues.get(key)); },
      async setExtensionUserConfig(key, value) { storageValues.set(key, structuredClone(value)); return true; },
    },
    sys_WebSocket: {
      register(_id, _uri, messageHandler, connectedHandler) { receive = messageHandler; queueMicrotask(connectedHandler); },
      close() {},
      send(_id, data) {
        const request = JSON.parse(data);
        void (async () => {
          if (request.operation === 'session.hello') {
            challenge = {
              protocol: 'pcb-agent-ipc/1',
              challenge_id: '00000000-0000-0000-0000-000000000021',
              session_id: '00000000-0000-0000-0000-000000000022',
              client_nonce: request.payload.client_nonce,
              server_nonce: 'panel_fixture_server_nonce_0123456789', expires_in_ms: 60_000,
            };
            await emitResponse(request, 'challenge', challenge);
          } else if (request.operation === 'session.prove') {
            const message = ['pcb-agent-ipc/1', challenge.challenge_id, challenge.session_id, challenge.client_nonce, challenge.server_nonce].join('\0');
            assert.equal(request.payload.proof, await hmacSha256Hex(token, message));
            sessionKey = await deriveSessionKey(token, message, request.payload.proof);
            await emitResponse(request, 'succeeded', { authenticated: true, session_id: challenge.session_id, protocol: 'pcb-agent-ipc/1', kernel_version: '0.1.0' });
          } else if (request.operation === 'health.get') {
            await emitResponse(request, 'succeeded', { ready: true, protocol: 'pcb-agent-ipc/1', kernel_version: '0.1.0', capabilities: ['model.validate'] });
          } else if (request.operation === 'task.submit') {
            await emitResponse(request, 'accepted', { task_id: request.task_id, status: 'accepted', request_sha256: 'a'.repeat(64) });
          }
        })().catch(error => receive({ data: JSON.stringify({ in_reply_to: request.message_id, error: error.message }) }));
      },
    },
  };

  globalThis.document = { getElementById: id => nodes.get(id), createElement: () => new Element() };
  globalThis.eda = api;
  try {
    const panel = await import('./panel.js');
    importedPanel = panel;
    panelNodes = nodes;
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    assert.equal(nodes.get('submit-ir').disabled, true);
    nodes.get('pairing-token').value = token;
    await nodes.get('connect-kernel').click();
    assert.equal(nodes.get('kernel-state').textContent, '已认证');
    assert.equal(nodes.get('pairing-token').value, '');
    assert.equal(nodes.get('submit-ir').disabled, false);
    assert.equal(nodes.get('refresh-task').disabled, true);

    tamperTaskResponse = true;
    await nodes.get('submit-ir').click();
    await waitFor(() => nodes.get('kernel-state').textContent === '未连接');
    assert.equal(nodes.get('submit-ir').disabled, true);
    assert.equal(nodes.get('refresh-task').disabled, true);
    assert.equal(nodes.get('cancel-task').disabled, true);
    assert.match(nodes.get('kernel-message').textContent, /响应认证失败/);

  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel keeps read-only capture available and disables task submission without storage', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = { getElementById: id => nodes.get(id), createElement: () => new Element() };
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' }; } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project', schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return []; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return []; } },
  };
  try {
    await import('./panel.js?storage-unavailable');
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    await waitFor(() => nodes.get('task-message').textContent.includes('任务存储不可用'));
    assert.equal(nodes.get('submit-ir').disabled, true);
    assert.equal(nodes.get('task-message').textContent.includes('只读读取工程'), true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel surfaces task history read errors and disables task submission', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = { getElementById: id => nodes.get(id), createElement: () => new Element() };
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' }; } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project', schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return []; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return []; } },
    sys_Storage: {
      async getExtensionUserConfig() { throw new Error('storage_read_denied'); },
      async setExtensionUserConfig() { return true; },
    },
  };
  try {
    await import('./panel.js?storage-read-failure');
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    await waitFor(() => nodes.get('task-message').textContent.includes('storage_read_denied'));
    assert.equal(nodes.get('submit-ir').disabled, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('edit form uses observed PCB inputs and disables edits without authenticated copy binding', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  assert.match(html, /<option value="copper\.line\.create" disabled>/);
  const reads = { project: 0, document: 0, boards: 0, components: 0 };
  let writeCount = 0;
  nodes.get('edit-operation').value = 'component.pose';
  const component = (id, designator) => ({
    getState_PrimitiveId: () => id,
    getState_Designator: () => designator,
    getState_Name: () => 'Panel fixture',
    getState_UniqueId: () => `${id}-unique`,
    getState_X: () => 12.5,
    getState_Y: () => 20.25,
    getState_Rotation: () => 0,
    getState_Mirror: () => false,
    getState_Layer: () => 1,
    getState_ComponentType: () => 'IC',
    async getAllPins() { return []; },
  });
  const api = {
    dmt_Project: { async getCurrentProjectInfo() {
      reads.project += 1;
      return { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' };
    } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      reads.document += 1;
      return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      reads.boards += 1;
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project',
        schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: {
      async getAll() { reads.components += 1; return [component('component-1', 'U1'), component('component-2', 'U2')]; },
      async modify() { writeCount += 1; throw new Error('write_must_not_run'); },
    },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return [{ net: 'GND', length: 0 }, { net: 'VCC', length: 0 }]; } },
    sys_Storage: {
      async getExtensionUserConfig() { return undefined; },
      async setExtensionUserConfig() { throw new Error('write_must_not_run'); },
    },
  };
  globalThis.document = { getElementById: id => nodes.get(id), createElement: () => new Element() };
  globalThis.eda = api;
  try {
    await import('./panel.js?native-edit-form');
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    assert.deepEqual(nodes.get('edit-component').children.map(option => option.value), ['component-1', 'component-2']);
    assert.deepEqual(nodes.get('edit-net').children.map(option => option.value), ['GND', 'VCC']);
    assert.equal(nodes.get('edit-x').value, '12.5');
    assert.equal(nodes.get('edit-y').value, '20.25');
    assert.equal(nodes.get('edit-check').disabled, true);
    assert.equal(nodes.get('edit-apply').disabled, true);
    assert.match(nodes.get('edit-message').textContent, /尚未从已认证内核取得/);

    const beforeLinePreflight = { ...reads };
    assert.equal(nodes.get('edit-check').disabled, true);
    assert.equal(nodes.get('edit-apply').disabled, true);

    nodes.get('edit-operation').value = 'copper.line.create';
    nodes.get('edit-operation').listeners.get('change')();
    assert.equal(nodes.get('edit-pose-fields').hidden, true);
    assert.equal(nodes.get('edit-line-fields').hidden, false);
    nodes.get('edit-layer').value = '1';
    nodes.get('edit-line-start-x').value = '10';
    nodes.get('edit-line-start-y').value = '20';
    nodes.get('edit-line-end-x').value = '40';
    nodes.get('edit-line-end-y').value = '20';
    nodes.get('edit-line-width').value = '8';
    for (const id of ['edit-layer', 'edit-line-start-x', 'edit-line-start-y', 'edit-line-end-x', 'edit-line-end-y', 'edit-line-width']) {
      nodes.get(id).listeners.get('input')();
    }
    assert.equal(nodes.get('edit-check').disabled, true);
    assert.deepEqual(reads, beforeLinePreflight);
    assert.equal(writeCount, 0);
    assert.equal(nodes.get('edit-apply').disabled, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel binds an authenticated copy before pose edits and revokes confirmation after disconnect', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousConnect = KernelConnection.prototype.connect;
  const previousBinding = KernelConnection.prototype.getNativeEditTarget;
  const pose = { x: 12.5, y: 20.25, rotation: 0 };
  const stored = new Map();
  let rejectBinding = false;
  let bindingCalls = 0;
  let writeCount = 0;
  const component = () => {
    const saved = { ...pose };
    return {
      getState_PrimitiveId: () => 'component-1', getState_Designator: () => 'U1',
      getState_Name: () => 'Panel fixture', getState_UniqueId: () => 'fixture-unique',
      getState_X: () => saved.x, getState_Y: () => saved.y, getState_Rotation: () => saved.rotation,
      getState_Layer: () => 1, getState_PrimitiveLock: () => false,
      async getAllPins() { return []; },
    };
  };
  const api = {
    dmt_Project: { async getCurrentProjectInfo() {
      return { uuid: 'panel-project', name: 'Panel Fixture', friendlyName: 'Panel Fixture' };
    } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project',
        schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: {
      async getAll() { return [component()]; }, async get() { return component(); },
      async modify(id, next) {
        assert.equal(id, 'component-1');
        writeCount += 1;
        Object.assign(pose, next);
        return component();
      },
    },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return []; } },
    sys_Storage: {
      async getExtensionUserConfig(key) { return structuredClone(stored.get(key)); },
      async setExtensionUserConfig(key, value) { stored.set(key, structuredClone(value)); return true; },
    },
  };
  KernelConnection.prototype.connect = async function () {
    this.connected = true;
    this.onState('connected', 'Synthetic authenticated kernel');
  };
  KernelConnection.prototype.getNativeEditTarget = async function (snapshot, host) {
    bindingCalls += 1;
    assert.equal(host.hostSessionId, 'synthetic-host-session');
    assert.equal(host.nativeIndex, 'C:/synthetic/native.eprj3');
    if (rejectBinding) throw new Error('native_edit_host_index_mismatch');
    const target = await targetForSnapshot(snapshot);
    return {
      schema_version: 'pcb-agent-native-copy/1', verified: true, session_id: host.hostSessionId,
      native_index: host.nativeIndex, project_uuid: 'panel-project', document_uuid: 'panel-pcb', pcb_uuid: 'panel-pcb',
      board_identity: 'panel-project/panel-schematic/panel-pcb', target_sha256: target.target_sha256,
      component_region: { shape: 'axis_aligned_rectangle', minX: 0, minY: 0, maxX: 100, maxY: 100 },
    };
  };
  nodes.get('edit-operation').value = 'component.pose';
  globalThis.document = { getElementById: id => nodes.get(id), createElement: () => new Element() };
  globalThis.eda = api;
  try {
    await import('./panel.js?bound-pose-edit');
    await waitFor(() => ['已读取', '读取失败'].includes(nodes.get('runtime-state').textContent));
    assert.equal(nodes.get('runtime-state').textContent, '已读取', nodes.get('message').textContent);
    await nodes.get('connect-kernel').click();
    assert.equal(nodes.get('edit-check').disabled, true);
    for (const [id, value] of [['edit-host-session', 'synthetic-host-session'], ['edit-native-index', 'C:/synthetic/native.eprj3'],
      ['edit-x', '17.5'], ['edit-rotation', '180']]) {
      nodes.get(id).value = value;
      nodes.get(id).listeners.get('input')();
    }
    assert.equal(nodes.get('edit-check').disabled, false);
    await nodes.get('edit-check').click();
    await waitFor(() => nodes.get('edit-confirm').disabled === false);
    assert.equal(writeCount, 0);
    assert.equal(nodes.get('edit-apply').disabled, true);

    await nodes.get('disconnect-kernel').click();
    assert.equal(nodes.get('edit-confirm').disabled, true);
    assert.equal(nodes.get('edit-apply').disabled, true);
    await nodes.get('connect-kernel').click();
    rejectBinding = true;
    await nodes.get('edit-check').click();
    await waitFor(() => nodes.get('edit-result').textContent.includes('native_edit_host_index_mismatch'));
    assert.equal(nodes.get('edit-apply').disabled, true);
    assert.equal(writeCount, 0);

    rejectBinding = false;
    await nodes.get('edit-check').click();
    await waitFor(() => nodes.get('edit-confirm').disabled === false);
    nodes.get('edit-confirm').checked = true;
    nodes.get('edit-confirm').listeners.get('change')();
    assert.equal(nodes.get('edit-apply').disabled, false);
    await nodes.get('edit-apply').click();
    await waitFor(() => nodes.get('edit-result').textContent.includes('"status": "succeeded"'));
    assert.deepEqual(pose, { x: 17.5, y: 20.25, rotation: 180 });
    assert.equal(writeCount, 1);
    assert.equal(bindingCalls, 4, 'Binding is checked again immediately before execution.');
    assert.match(nodes.get('edit-state').textContent, /尚未保存/);
    assert.equal(nodes.get('edit-apply').disabled, true);
    await nodes.get('edit-apply').click();
    assert.equal(writeCount, 1);
  } finally {
    KernelConnection.prototype.connect = previousConnect;
    if (previousBinding) KernelConnection.prototype.getNativeEditTarget = previousBinding;
    else delete KernelConnection.prototype.getNativeEditTarget;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel renders ambiguous pins and Pads outside component rows', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = { getElementById: id => panelNodes.get(id), createElement: () => new Element() };
  globalThis.eda = undefined;
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = { status: 'unknown', value: null, reason: 'not_observed' };
    const components = ['A', 'B'].map(designator => ({
      primitiveId: unknown, designator: observed(designator), name: unknown,
      x: unknown, y: unknown, rotation: unknown, layer: unknown,
    })).concat([{
      primitiveId: observed('component-1'), designator: observed('C1'), name: unknown,
      x: unknown, y: unknown, rotation: unknown, layer: unknown,
    }, ...['D1', 'D2'].map(designator => ({
      primitiveId: observed('duplicate-id'), designator: observed(designator), name: unknown,
      x: unknown, y: unknown, rotation: unknown, layer: unknown,
    }))]);
    const pins = [
      { componentPrimitiveId: unknown, number: observed('1'), name: observed('VCC'), noConnect: unknown },
      { componentPrimitiveId: observed('component-1'), number: observed('2'), name: observed('GND'), noConnect: observed(false) },
      { componentPrimitiveId: observed('duplicate-id'), number: observed('3'), name: observed('DUP'), noConnect: observed(false) },
    ];
    const pad = (primitiveId, componentId, parentId) => ({
      primitiveId: observed(primitiveId),
      componentPrimitiveId: componentId,
      parentComponentPrimitiveId: parentId,
      number: observed(primitiveId),
      net: unknown,
      layer: unknown,
    });
    const pads = [
      pad('pad-empty-parent', unknown, observed('')),
      pad('pad-orphan', unknown, observed('missing-component')),
      pad('pad-duplicate-parent', unknown, observed('duplicate-id')),
      pad('pad-conflicting-parent', observed('component-1'), observed('duplicate-id')),
      pad('pad-unknown-owner', unknown, unknown),
      pad('pad-known-owner', observed('component-1'), unknown),
    ];
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 1 }),
      details: { components, pins, pads, nets: [] },
    });
    const inventoryRows = panelNodes.get('inventory').children;
    const unknownComponents = inventoryRows.filter(row => row.className === 'component-row'
      && row.children[1]?.textContent === '未知');
    assert.equal(unknownComponents.length, 2);
    assert.ok(unknownComponents.every(row => row.children.every(child =>
      !(child.className === 'object-list' && child.textContent.startsWith('逻辑 Pin：')))));
    assert.ok(unknownComponents.every(row => row.children.every(child =>
      !(child.className === 'object-list' && child.textContent.startsWith('物理 Pad：')))));
    assert.ok(inventoryRows.some(row => row.className === 'object-list'
      && row.textContent === '未关联或归属未知 Pin：1 VCC · NC 未知；3 DUP'));
    const unassociatedPads = inventoryRows.find(row => row.className === 'object-list'
      && row.textContent.startsWith('未关联或归属未知物理 Pad：'));
    assert.ok(unassociatedPads);
    assert.match(unassociatedPads.textContent, /pad-empty-parent.*组件 ID 为空或无效/);
    assert.match(unassociatedPads.textContent, /pad-orphan.*引用器件不存在/);
    assert.match(unassociatedPads.textContent, /pad-duplicate-parent.*器件 ID 不唯一/);
    assert.match(unassociatedPads.textContent, /pad-conflicting-parent.*组件归属证据冲突/);
    assert.match(unassociatedPads.textContent, /pad-unknown-owner.*组件归属未观测/);
    const knownComponent = inventoryRows.find(row => row.className === 'component-row'
      && row.children[1]?.textContent === 'component-1');
    assert.ok(knownComponent?.children.some(child => child.className === 'object-list'
      && child.textContent === '逻辑 Pin：2 GND'));
    assert.ok(knownComponent?.children.some(child => child.className === 'object-list'
      && child.textContent === '物理 Pad：Pad pad-known-owner / pad-known-owner / Net 未知 / Layer 未知'));
    const duplicateComponents = inventoryRows.filter(row => row.className === 'component-row'
      && ['D1', 'D2'].includes(row.children[0]?.textContent));
    assert.equal(duplicateComponents.length, 2);
    assert.ok(duplicateComponents.every(row => row.children.every(child =>
      !(child.className === 'object-list' && child.textContent.startsWith('物理 Pad：')))));
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});
