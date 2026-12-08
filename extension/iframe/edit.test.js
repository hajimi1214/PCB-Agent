import assert from 'node:assert/strict';
import test from 'node:test';
import { createStorageAttemptStore, NativeEditExecutor } from './edit.js';

const region = { shape: 'axis_aligned_rectangle', minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
const pose = { type: 'component.pose', primitiveId: 'component-fixture', x: 120.5, y: 80.25, rotation: 90 };
const line = { type: 'copper.line.create', net: 'FIXTURE_NET', layer: 1,
  startX: 200.5, startY: 400.25, endX: 800.5, endY: 400.25, lineWidth: 10.5 };
const lineModify = { type: 'copper.line.modify', primitiveId: 'existing-line',
  startX: 250, startY: 310, endX: 720, endY: 310, lineWidth: 12 };
const lineDelete = { type: 'copper.line.delete', primitiveId: 'existing-line' };
const via = { type: 'copper.via.create', net: 'FIXTURE_NET', x: 450, y: 450, holeDiameter: 8, diameter: 18 };

function nativeComponent(state) {
  const saved = { ...state };
  return {
    getState_PrimitiveId: () => saved.primitiveId,
    getState_Designator: () => 'U_FIXTURE',
    getState_Name: () => 'Synthetic fixture',
    getState_UniqueId: () => 'synthetic-instance',
    getState_X: () => saved.x,
    getState_Y: () => saved.y,
    getState_Rotation: () => saved.rotation,
    getState_Layer: () => 1,
    getState_PrimitiveLock: () => saved.primitiveLock,
    getAllPins: async () => [],
  };
}

function nativeLine(state) {
  const saved = { ...state };
  return {
    getState_PrimitiveId: () => saved.primitiveId,
    getState_Net: () => saved.net,
    getState_Layer: () => saved.layer,
    getState_StartX: () => saved.startX,
    getState_StartY: () => saved.startY,
    getState_EndX: () => saved.endX,
    getState_EndY: () => saved.endY,
    getState_LineWidth: () => saved.lineWidth,
    getState_PrimitiveLock: () => saved.primitiveLock ?? false,
  };
}

function nativeVia(state) {
  const saved = { ...state };
  return {
    getState_PrimitiveId: () => saved.primitiveId,
    getState_Net: () => saved.net,
    getState_X: () => saved.x,
    getState_Y: () => saved.y,
    getState_HoleDiameter: () => saved.holeDiameter,
    getState_Diameter: () => saved.diameter,
    getState_ViaType: () => saved.viaType,
    getState_DesignRuleBlindViaName: () => saved.designRuleBlindViaName,
    getState_PrimitiveLock: () => saved.primitiveLock,
  };
}

function memoryAttemptStore() {
  const state = { records: [], calls: [], failReserve: false, failFinish: false };
  return {
    state,
    async load() { state.calls.push('load'); return structuredClone(state.records); },
    async reserve(record) {
      state.calls.push('reserve');
      if (state.failReserve) throw new Error('attempt_store_reserve_failed');
      if (state.records.some(item => item.attemptId === record.attemptId ||
        (item.targetKey === record.targetKey && ['starting', 'outcome_unknown'].includes(item.status)))) {
        throw new Error('attempt_target_locked');
      }
      state.records.push({ ...record, status: 'starting', consumed: true });
    },
    async finish(attemptId, status) {
      state.calls.push(`finish:${status}`);
      if (state.failFinish) throw new Error('attempt_store_finish_failed');
      const record = state.records.find(item => item.attemptId === attemptId);
      if (!record || (record.status !== 'starting' && status !== 'outcome_unknown')) throw new Error('attempt_not_reserved');
      record.status = status;
    },
  };
}

function fixture({ attemptStore = memoryAttemptStore() } = {}) {
  const state = {
    project: 'project-fixture', schematic: 'schematic-fixture', document: 'pcb-fixture', documentType: 3,
    component: { primitiveId: 'component-fixture', x: 10.5, y: 20.25, rotation: 0, primitiveLock: false },
    layers: [{ id: 1, type: 'SIGNAL', layerStatus: 1, locked: false }, { id: 2, type: 'SIGNAL', layerStatus: 1, locked: false }],
    lines: [], vias: [], calls: [], nextAttempt: 1,
  };
  const registration = {
    schema_version: 'pcb-agent-native-copy/1', verified: true, session_id: 'synthetic-session',
    project_uuid: 'project-fixture', document_uuid: 'pcb-fixture', pcb_uuid: 'pcb-fixture',
    board_identity: 'project-fixture/schematic-fixture/pcb-fixture', component_region: { ...region },
  };
  const api = {
    dmt_Project: { async getCurrentProjectInfo() {
      state.onIdentity?.();
      return { uuid: state.project, friendlyName: 'Synthetic project', name: 'fixture' };
    } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      return { uuid: state.document, documentType: state.documentType, parentProjectUuid: state.project };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ parentProjectUuid: 'project-fixture', name: 'Synthetic board',
        schematic: { uuid: state.schematic, page: [] }, pcb: { uuid: 'pcb-fixture' } }];
    } },
    pcb_PrimitiveComponent: {
      async getAll() {
        state.calls.push('component.getAll');
        return [nativeComponent(state.component)];
      },
      async get(id) {
        state.calls.push('component.get');
        return state.onGetComponent ? state.onGetComponent(id) : nativeComponent(state.component);
      },
      async modify(id, properties) {
        state.calls.push('component.modify');
        state.onDispatch?.();
        if (state.onModify) return state.onModify(id, properties);
        const stale = nativeComponent(state.component);
        Object.assign(state.component, properties);
        return stale;
      },
    },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return [{ net: 'FIXTURE_NET', length: 0 }]; } },
    pcb_Layer: { async getAllLayers() { return state.layers; } },
    pcb_PrimitiveLine: {
      async getAll() {
        state.calls.push('line.getAll');
        state.onGetAllLines?.();
        return state.lines.map(nativeLine);
      },
      async get(id) {
        state.calls.push('line.get');
        const found = state.lines.find(item => item.primitiveId === id);
        return state.onGetLine ? state.onGetLine(id) : found && nativeLine(found);
      },
      async create(net, layer, startX, startY, endX, endY, lineWidth, primitiveLock) {
        state.calls.push('line.create');
        state.onDispatch?.();
        const requested = { primitiveId: 'created-line', net, layer, startX, startY, endX, endY, lineWidth };
        assert.equal(primitiveLock, false);
        if (state.onCreate) return state.onCreate(requested);
        state.lines.push(requested);
        return nativeLine(requested);
      },
      async modify(id, properties) {
        state.calls.push('line.modify');
        state.onDispatch?.();
        if (state.onModifyLine) return state.onModifyLine(id, properties);
        const found = state.lines.find(item => item.primitiveId === id);
        if (!found) return undefined;
        Object.assign(found, properties);
        return nativeLine(found);
      },
      async delete(ids) {
        state.calls.push('line.delete');
        state.onDispatch?.();
        if (state.onDeleteLine) return state.onDeleteLine(ids);
        state.lines = state.lines.filter(item => !ids.includes(item.primitiveId));
        return true;
      },
    },
    pcb_PrimitiveVia: {
      async getAll() {
        state.calls.push('via.getAll');
        return state.vias.map(nativeVia);
      },
      async get(id) {
        state.calls.push('via.get');
        const found = state.vias.find(item => item.primitiveId === id);
        return found && nativeVia(found);
      },
      async create(net, x, y, holeDiameter, diameter, viaType, designRuleBlindViaName, _maskExpansion, primitiveLock) {
        state.calls.push('via.create');
        state.onDispatch?.();
        const created = { primitiveId: `created-via-${state.nextAttempt}`, net, x, y, holeDiameter, diameter,
          viaType, designRuleBlindViaName, primitiveLock };
        if (state.onCreateVia) return state.onCreateVia(created);
        state.vias.push(created);
        return nativeVia(created);
      },
    },
  };
  const registrations = { isolated: registration };
  const executor = new NativeEditExecutor({ api, registeredTargets: registrations, attemptStore,
    createAttemptId: () => `synthetic-attempt-${state.nextAttempt++}`,
    async captureLineConstraints({ target }) {
      return { status: 'observed', target_sha256: target.target_sha256, region: { ...region },
        minimum_width: 8, maximum_width: 20, signal_layer_ids: [1] };
    },
    async captureViaConstraints({ target }) {
      return { status: 'observed', target_sha256: target.target_sha256, region: { ...region },
        minimum_hole_diameter: 6, maximum_hole_diameter: 40, minimum_diameter: 14,
        minimum_annular_ring: 3, minimum_clearance: 5, signal_layer_ids: [1, 2] };
    },
  });
  const confirm = prepared => ({ targetId: prepared.targetId, attemptId: prepared.attemptId,
    confirmed: true, confirmationSha256: prepared.confirmationSha256 });
  return { api, state, registration, registrations, executor, attemptStore, confirm };
}

test('storage attempt store persists consumed records and verifies successful writes by readback', async () => {
  const values = new Map();
  const calls = [];
  const storage = {
    getExtensionUserConfig(key) { calls.push('get'); return structuredClone(values.get(key)); },
    async setExtensionUserConfig(key, value) { calls.push('set'); values.set(key, structuredClone(value)); return true; },
  };
  const store = createStorageAttemptStore(storage, 'test-attempts');
  assert.deepEqual(await store.load(), []);
  const record = { attemptId: 'storage-attempt', targetKey: 'a'.repeat(64),
    targetSha256: 'b'.repeat(64), baselineSha256: 'c'.repeat(64) };
  await store.reserve(record);
  assert.equal((await store.load())[0].status, 'starting');
  await store.finish(record.attemptId, 'succeeded');
  assert.equal((await store.load())[0].status, 'succeeded');
  assert.ok(calls.includes('set') && calls.includes('get'));
});

test('storage attempt store keeps unresolved and unknown targets locked but releases terminal success', async () => {
  const values = new Map();
  const storage = {
    getExtensionUserConfig: key => structuredClone(values.get(key)),
    async setExtensionUserConfig(key, value) { values.set(key, structuredClone(value)); return true; },
  };
  const store = createStorageAttemptStore(storage, 'target-locks');
  const first = { attemptId: 'attempt-one', targetKey: 'a'.repeat(64),
    targetSha256: 'b'.repeat(64), baselineSha256: 'c'.repeat(64) };
  const second = { ...first, attemptId: 'attempt-two' };
  await store.reserve(first);
  await assert.rejects(store.reserve(second), /attempt_target_locked/);
  await store.finish(first.attemptId, 'succeeded');
  await store.reserve(second);
  await store.finish(second.attemptId, 'outcome_unknown');
  await assert.rejects(store.reserve({ ...second, attemptId: 'attempt-three' }), /attempt_target_locked/);
});

test('storage attempt store rejects false writes, mismatched readback, and malformed histories', async () => {
  const rejectedWrite = createStorageAttemptStore({
    getExtensionUserConfig: () => undefined,
    async setExtensionUserConfig() { return false; },
  }, 'false-write');
  const record = { attemptId: 'storage-attempt', targetKey: 'a'.repeat(64),
    targetSha256: 'b'.repeat(64), baselineSha256: 'c'.repeat(64) };
  await assert.rejects(rejectedWrite.reserve(record), /attempt_store_write_failed/);

  const mismatchedReadback = createStorageAttemptStore({
    getExtensionUserConfig: () => undefined,
    async setExtensionUserConfig() { return true; },
  }, 'mismatch');
  await assert.rejects(mismatchedReadback.reserve(record), /attempt_store_readback_failed/);

  const saved = { ...record, status: 'starting', consumed: true };
  for (const history of [
    { schema_version: 'wrong', attempts: [] },
    { schema_version: 'pcb-agent-edit-attempt-journal/1', attempts: [{ ...saved, consumed: false }] },
    { schema_version: 'pcb-agent-edit-attempt-journal/1', attempts: [{ ...saved, targetKey: 'wrong' }] },
    { schema_version: 'pcb-agent-edit-attempt-journal/1', attempts: [{ ...saved, status: 'prepared' }] },
    { schema_version: 'pcb-agent-edit-attempt-journal/1', attempts: [saved, saved] },
  ]) {
    const malformed = createStorageAttemptStore({
      getExtensionUserConfig: () => history,
      async setExtensionUserConfig() { return true; },
    }, 'malformed');
    await assert.rejects(malformed.load(), /attempt_store_history_invalid/);
  }
});

test('pose dispatch uses only x/y/rotation, records attempt first, and rereads native get/getAll', async () => {
  const { state, executor, attemptStore, confirm } = fixture();
  const prepared = await executor.prepare('isolated', pose);
  assert.equal(prepared.status, 'prepared');
  assert.match(prepared.baselineSha256, /^[0-9a-f]{64}$/);
  assert.match(prepared.confirmationSha256, /^[0-9a-f]{64}$/);
  state.onDispatch = () => {
    assert.equal(executor.attempts.get(prepared.attemptId).status, 'dispatching');
    assert.equal(attemptStore.state.records[0].status, 'starting');
    assert.equal(attemptStore.state.records[0].consumed, true);
  };
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'succeeded');
  assert.deepEqual(receipt.persistence, { save: 'not_requested', independentReopen: 'not_verified' });
  const dispatchIndex = state.calls.indexOf('component.modify');
  assert.ok(state.calls.indexOf('component.get', dispatchIndex) > dispatchIndex);
  assert.ok(state.calls.indexOf('component.getAll', dispatchIndex) > dispatchIndex);
  assert.equal(receipt.postcondition.after.x, pose.x);
  assert.equal(receipt.postcondition.after.rotation, pose.rotation);
  await assert.rejects(executor.apply(confirm(prepared)), /attempt_already_consumed/);
  assert.equal(state.calls.filter(call => call === 'component.modify').length, 1);
});

test('registration, current PCB scope, and user confirmation are mandatory', async () => {
  const { executor, registrations, registration, state, confirm } = fixture();
  await assert.rejects(executor.prepare('unregistered', pose), /registered_copy_required/);
  registrations.isolated = { ...registration, verified: false };
  await assert.rejects(executor.prepare('isolated', pose), /not_registered/);
  registrations.isolated = registration;
  const prepared = await executor.prepare('isolated', pose);
  await assert.rejects(executor.apply({ ...confirm(prepared), confirmed: false }), /authorization_required/);
  await assert.rejects(executor.apply({ ...confirm(prepared), confirmationSha256: 'wrong-summary' }), /authorization_required/);
  state.documentType = 1;
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'failed');
  assert.equal(state.calls.includes('component.modify'), false);
});

test('closed typed operations reject foreign fields, scripts, nonfinite coordinates and protected network changes', async () => {
  const { executor, state } = fixture();
  for (const operation of [
    { type: 'eval', code: 'synthetic' }, { ...pose, net: 'OTHER_NET' }, { ...pose, layer: 2 },
    { ...pose, primitiveLock: false }, { ...pose, x: Infinity }, { ...pose, y: NaN },
    { ...pose, x: 2000 }, { ...pose, rotation: 360 }, { ...line, net: '' },
    { ...line, net: 'NEW_NET' }, { ...line, layer: 11 }, { ...line, lineWidth: 0 },
    { ...line, lineWidth: 5 }, { ...line, lineWidth: 25 }, { ...line, endX: 1500 },
    { ...line, startX: 1 },
    { ...line, endX: line.startX, endY: line.startY },
    { ...lineModify, net: 'OTHER_NET' }, { ...lineDelete, net: 'OTHER_NET' },
    { ...via, viaType: 1 }, { ...via, net: 'NEW_NET' }, { ...via, diameter: via.holeDiameter },
  ]) await assert.rejects(executor.prepare('isolated', operation));
  assert.equal(state.calls.includes('component.modify'), false);
  assert.equal(state.calls.includes('line.create'), false);
});

test('project, document, registration and captured baseline drift refuse dispatch', async () => {
  for (const change of [
    fixtureState => { fixtureState.state.project = 'different-project'; },
    fixtureState => { fixtureState.state.document = 'different-document'; },
    fixtureState => { fixtureState.registration.session_id = 'different-session'; },
    fixtureState => { fixtureState.state.component.x += 1; },
  ]) {
    const fixtureState = fixture();
    const prepared = await fixtureState.executor.prepare('isolated', pose);
    change(fixtureState);
    const receipt = await fixtureState.executor.apply(fixtureState.confirm(prepared));
    assert.equal(receipt.status, 'failed');
    assert.equal(fixtureState.state.calls.includes('component.modify'), false);
  }
});

test('target change during the last native reads prevents the fixed write call', async () => {
  const { executor, state, confirm } = fixture();
  const prepared = await executor.prepare('isolated', line);
  state.onGetAllLines = () => { state.document = 'different-document'; };
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'failed');
  assert.equal(state.calls.includes('line.create'), false);
});

test('a write exception remains outcome_unknown and blocks both the attempt and a new target attempt', async () => {
  const { executor, state, confirm } = fixture();
  const prepared = await executor.prepare('isolated', pose);
  state.onModify = () => { throw new Error('simulated lost native result'); };
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'outcome_unknown');
  await assert.rejects(executor.apply(confirm(prepared)), /outcome_unknown_no_replay/);
  await assert.rejects(executor.prepare('isolated', pose), /outcome_unknown_no_replay/);
  assert.equal(state.calls.filter(call => call === 'component.modify').length, 1);
});

test('business result failure is retained, fresh state is still read, and the attempt stays consumed', async () => {
  for (const type of ['component.pose', 'copper.line.create']) {
    const { executor, state, confirm } = fixture();
    state.onModify = () => undefined;
    state.onCreate = () => undefined;
    const prepared = await executor.prepare('isolated', type === 'component.pose' ? pose : line);
    const receipt = await executor.apply(confirm(prepared));
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.error, 'native_business_result_failed');
    const dispatchIndex = state.calls.findIndex(call => call === 'component.modify' || call === 'line.create');
    assert.ok(state.calls.slice(dispatchIndex + 1).some(call => call === 'component.get' || call === 'line.getAll'));
    await assert.rejects(executor.apply(confirm(prepared)), /attempt_already_consumed/);
  }
});

test('a native success object with an unchanged pose fails its postcondition', async () => {
  const { executor, state, confirm } = fixture();
  state.onModify = () => nativeComponent(state.component);
  const prepared = await executor.prepare('isolated', pose);
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.error, 'postcondition_failed');
});

test('readback unavailable or active target drift after dispatch is unknown, never retried', async () => {
  for (const drift of [false, true]) {
    const { executor, state, confirm } = fixture();
    const prepared = await executor.prepare('isolated', pose);
    state.onModify = () => {
      Object.assign(state.component, pose);
      if (drift) state.document = 'different-document';
      else state.onGetComponent = () => { throw new Error('simulated read failure'); };
      return nativeComponent(state.component);
    };
    const receipt = await executor.apply(confirm(prepared));
    assert.equal(receipt.status, 'outcome_unknown');
    assert.equal(state.calls.filter(call => call === 'component.modify').length, 1);
  }
});

test('same attempt cannot run concurrently while an EDA call remains unresolved', async () => {
  const { executor, state, confirm } = fixture();
  const prepared = await executor.prepare('isolated', pose);
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  state.onModify = async () => {
    entered();
    await new Promise(resolve => { release = resolve; });
    Object.assign(state.component, pose);
    return nativeComponent(state.component);
  };
  const applying = executor.apply(confirm(prepared));
  await started;
  await assert.rejects(executor.apply(confirm(prepared)), /attempt_already_consumed/);
  release();
  assert.equal((await applying).status, 'succeeded');
  assert.equal(state.calls.filter(call => call === 'component.modify').length, 1);
});

test('existing-net copper line verifies geometry through fresh native get/getAll and leaves save unverified', async () => {
  const { executor, state, confirm } = fixture();
  const prepared = await executor.prepare('isolated', line);
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.postcondition.coverageVerified, true);
  assert.equal(receipt.persistence.independentReopen, 'not_verified');
  const dispatchIndex = state.calls.indexOf('line.create');
  assert.ok(state.calls.indexOf('line.get', dispatchIndex) > dispatchIndex);
  assert.ok(state.calls.indexOf('line.getAll', dispatchIndex) > dispatchIndex);
});

test('existing-net copper line modification preserves net and layer and verifies native get/getAll', async () => {
  const { executor, state, confirm } = fixture();
  state.lines.push({ primitiveId: 'existing-line', net: 'FIXTURE_NET', layer: 1,
    startX: 100, startY: 300, endX: 200, endY: 300, lineWidth: 10, primitiveLock: false });
  const prepared = await executor.prepare('isolated', lineModify);
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.postcondition.coverageVerified, true);
  assert.equal(receipt.postcondition.after.primitiveId, 'existing-line');
  assert.equal(receipt.postcondition.after.net, 'FIXTURE_NET');
  assert.equal(receipt.postcondition.after.layer, 1);
  assert.deepEqual(state.lines[0], { primitiveId: 'existing-line', net: 'FIXTURE_NET', layer: 1,
    startX: lineModify.startX, startY: lineModify.startY, endX: lineModify.endX, endY: lineModify.endY,
    lineWidth: lineModify.lineWidth, primitiveLock: false });
  const dispatchIndex = state.calls.indexOf('line.modify');
  assert.ok(state.calls.indexOf('line.get', dispatchIndex) > dispatchIndex);
  assert.ok(state.calls.indexOf('line.getAll', dispatchIndex) > dispatchIndex);
});

test('existing-net copper line deletion confirms absence and preserves unrelated lines', async () => {
  const { executor, state, confirm } = fixture();
  state.lines.push(
    { primitiveId: 'existing-line', net: 'FIXTURE_NET', layer: 1,
      startX: 100, startY: 300, endX: 200, endY: 300, lineWidth: 10, primitiveLock: false },
    { primitiveId: 'unrelated-line', net: 'FIXTURE_NET', layer: 1,
      startX: 100, startY: 500, endX: 200, endY: 500, lineWidth: 10, primitiveLock: false },
  );
  const prepared = await executor.prepare('isolated', lineDelete);
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.postcondition.removed, true);
  assert.deepEqual(state.lines.map(item => item.primitiveId), ['unrelated-line']);
  assert.ok(state.calls.indexOf('line.delete') < state.calls.lastIndexOf('line.get'));
  assert.ok(state.calls.indexOf('line.getAll', state.calls.indexOf('line.delete')) > state.calls.indexOf('line.delete'));
});

test('through-hole via creation binds observed constraints and verifies native get/getAll', async () => {
  const { executor, state, confirm } = fixture();
  const prepared = await executor.prepare('isolated', via);
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.postcondition.throughHoleVerified, true);
  assert.equal(receipt.postcondition.readback.viaType, 0);
  assert.equal(receipt.postcondition.readback.net, via.net);
  assert.equal(receipt.postcondition.readback.primitiveLock, false);
  assert.equal(state.vias.length, 1);
  assert.equal(state.vias[0].viaType, 0);
  assert.equal(state.vias[0].designRuleBlindViaName, null);
  assert.equal(state.vias[0].primitiveLock, false);
  const dispatchIndex = state.calls.indexOf('via.create');
  assert.ok(state.calls.indexOf('via.get', dispatchIndex) > dispatchIndex);
  assert.ok(state.calls.indexOf('via.getAll', dispatchIndex) > dispatchIndex);
});

test('via creation refuses missing constraints, bad dimensions, region overflow and foreign-net clearance', async () => {
  const missing = fixture();
  missing.executor.captureViaConstraints = null;
  await assert.rejects(missing.executor.prepare('isolated', via), /via_constraints_unavailable/);

  for (const operation of [
    { ...via, holeDiameter: 5 }, { ...via, diameter: 13 }, { ...via, x: 995 },
  ]) {
    const { executor, state } = fixture();
    await assert.rejects(executor.prepare('isolated', operation));
    assert.equal(state.calls.includes('via.create'), false);
  }

  const blocked = fixture();
  blocked.state.lines.push({ primitiveId: 'foreign-line', net: 'OTHER_NET', layer: 1,
    startX: via.x, startY: via.y - 30, endX: via.x, endY: via.y + 30, lineWidth: 10, primitiveLock: false });
  await assert.rejects(blocked.executor.prepare('isolated', via), /via_line_clearance_conflict/);
  assert.equal(blocked.state.calls.includes('via.create'), false);
});

test('native split creates two segments and passes continuous geometry coverage without a plus-one count rule', async () => {
  const { executor, state, confirm } = fixture();
  state.onCreate = requested => {
    const midpoint = (requested.startX + requested.endX) / 2;
    state.lines.push({ ...requested, endX: midpoint }, { ...requested, primitiveId: 'split-line', startX: midpoint });
    return nativeLine(state.lines[0]);
  };
  const prepared = await executor.prepare('isolated', line);
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'succeeded');
  assert.equal(receipt.postcondition.baselineLineCount, 0);
  assert.equal(receipt.postcondition.readbackLineCount, 2);
});

test('a count increase cannot hide wrong net, layer, width, or a gap in the requested line', async () => {
  for (const change of [
    requested => ({ ...requested, net: 'OTHER_NET' }),
    requested => ({ ...requested, layer: 2 }),
    requested => ({ ...requested, lineWidth: 11 }),
    requested => ({ ...requested, endX: requested.endX - 1 }),
  ]) {
    const { executor, state, confirm } = fixture();
    state.onCreate = requested => {
      state.lines.push(change(requested));
      return nativeLine(state.lines[0]);
    };
    const prepared = await executor.prepare('isolated', line);
    const receipt = await executor.apply(confirm(prepared));
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.error, 'postcondition_failed');
  }
});

test('line get and getAll must agree, and native signal layer availability is rechecked before dispatch', async () => {
  const { executor, state, confirm } = fixture();
  let prepared = await executor.prepare('isolated', line);
  state.layers[0].type = 'PLANE';
  assert.equal((await executor.apply(confirm(prepared))).status, 'failed');
  assert.equal(state.calls.includes('line.create'), false);
  state.layers[0].type = 'SIGNAL';
  prepared = await executor.prepare('isolated', line);
  state.onGetLine = () => nativeLine({ ...state.lines[0], endX: line.endX - 1 });
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.error, 'postcondition_failed');
});

test('preexisting geometry, missing line constraints, and duplicate generated attempts refuse preparation', async () => {
  const { executor, state } = fixture();
  state.lines.push({ ...line, primitiveId: 'preexisting-line' });
  await assert.rejects(executor.prepare('isolated', line), /line_geometry_already_present/);
  state.lines = [];
  const captureConstraints = executor.captureLineConstraints;
  executor.captureLineConstraints = null;
  await assert.rejects(executor.prepare('isolated', line), /line_constraints_unavailable/);
  executor.captureLineConstraints = captureConstraints;
  executor.createAttemptId = () => 'one-attempt';
  await executor.prepare('isolated', pose);
  await assert.rejects(executor.prepare('isolated', line), /attempt_id_not_unique/);
});

test('a missing durable store or unreadable history refuses all native writes', async () => {
  const { api, registrations } = fixture();
  assert.throws(() => new NativeEditExecutor({ api, registeredTargets: registrations }), /durable_attempt_store_required/);
  const attemptStore = memoryAttemptStore();
  attemptStore.load = async () => { throw new Error('storage_unavailable'); };
  const { executor, state } = fixture({ attemptStore });
  await assert.rejects(executor.prepare('isolated', pose), /storage_unavailable/);
  assert.equal(state.calls.includes('component.modify'), false);
});

test('reservation failures consume the in-memory attempt and never reach native dispatch', async () => {
  const { executor, state, attemptStore, confirm } = fixture();
  const prepared = await executor.prepare('isolated', pose);
  attemptStore.state.failReserve = true;
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'outcome_unknown');
  assert.equal(state.calls.includes('component.modify'), false);
  await assert.rejects(executor.apply(confirm(prepared)), /outcome_unknown_no_replay/);
  await assert.rejects(executor.prepare('isolated', pose), /outcome_unknown_no_replay/);
});

test('terminal persistence failure leaves a durable starting record and locks after reconstruction', async () => {
  const { executor, state, attemptStore, confirm } = fixture();
  const prepared = await executor.prepare('isolated', pose);
  attemptStore.state.failFinish = true;
  const receipt = await executor.apply(confirm(prepared));
  assert.equal(receipt.status, 'outcome_unknown');
  assert.equal(receipt.error, 'attempt_store_finish_failed');
  assert.equal(state.calls.filter(call => call === 'component.modify').length, 1);
  assert.equal(attemptStore.state.records[0].status, 'starting');
  await assert.rejects(executor.prepare('isolated', pose), /outcome_unknown_no_replay/);
  const restarted = fixture({ attemptStore });
  await assert.rejects(restarted.executor.prepare('isolated', pose), /outcome_unknown_no_replay/);
  await assert.rejects(restarted.executor.apply(confirm(prepared)), /outcome_unknown_no_replay/);
  assert.equal(restarted.state.calls.includes('component.modify'), false);
});

test('reconstruction blocks unresolved attempts even through a different registered target name', async () => {
  const attemptStore = memoryAttemptStore();
  const first = fixture({ attemptStore });
  const prepared = await first.executor.prepare('isolated', pose);
  const targetKey = first.executor.attempts.get(prepared.attemptId).targetKey;
  await attemptStore.reserve({ attemptId: prepared.attemptId, targetKey,
    targetSha256: 'b'.repeat(64), baselineSha256: prepared.baselineSha256 });
  const restarted = fixture({ attemptStore });
  restarted.registrations.alias = { ...restarted.registration, session_id: 'new-session' };
  await assert.rejects(restarted.executor.prepare('alias', pose), /outcome_unknown_no_replay/);
  assert.equal(restarted.state.calls.includes('component.modify'), false);
});

test('changing a PCB schematic association cannot bypass a persisted unknown resource lock', async () => {
  const first = fixture();
  const prepared = await first.executor.prepare('isolated', pose);
  first.state.onModify = () => { throw new Error('native_result_lost'); };
  assert.equal((await first.executor.apply(first.confirm(prepared))).status, 'outcome_unknown');

  const restarted = fixture({ attemptStore: first.attemptStore });
  restarted.state.schematic = 'different-schematic';
  restarted.registration.board_identity = 'project-fixture/different-schematic/pcb-fixture';
  await assert.rejects(restarted.executor.prepare('isolated', pose), /outcome_unknown_no_replay/);
  assert.equal(restarted.state.calls.includes('component.modify'), false);
});

test('a committed verified success survives terminal readback failure without replaying its attempt', async () => {
  const values = new Map();
  let failReadback = false;
  const storage = {
    getExtensionUserConfig(key) {
      if (failReadback) {
        failReadback = false;
        throw new Error('terminal_readback_unavailable');
      }
      return structuredClone(values.get(key));
    },
    async setExtensionUserConfig(key, value) {
      const status = value.attempts[0].status;
      if (status === 'outcome_unknown') return false;
      values.set(key, structuredClone(value));
      if (status === 'succeeded') failReadback = true;
      return true;
    },
  };
  const first = fixture({ attemptStore: createStorageAttemptStore(storage, 'post-commit-test') });
  const prepared = await first.executor.prepare('isolated', pose);
  const receipt = await first.executor.apply(first.confirm(prepared));
  assert.equal(receipt.status, 'outcome_unknown');
  assert.equal(receipt.error, 'attempt_store_finish_failed');
  assert.equal(first.state.calls.filter(call => call === 'component.modify').length, 1);
  await assert.rejects(first.executor.prepare('isolated', pose), /outcome_unknown_no_replay/);
  assert.equal(values.get('post-commit-test').attempts[0].status, 'succeeded');

  const restarted = fixture({ attemptStore: createStorageAttemptStore(storage, 'post-commit-test') });
  Object.assign(restarted.state.component, { x: pose.x, y: pose.y, rotation: pose.rotation });
  await assert.rejects(restarted.executor.apply(first.confirm(prepared)), /attempt_already_consumed/);
  restarted.state.nextAttempt = 2;
  const next = await restarted.executor.prepare('isolated', { ...pose, x: pose.x + 1 });
  assert.equal(next.status, 'prepared');
  assert.equal(restarted.state.calls.includes('component.modify'), false);
});

test('different attempts and target aliases cannot write the same native target concurrently', async () => {
  const { executor, state, registration, registrations, confirm } = fixture();
  registrations.alias = registration;
  const first = await executor.prepare('isolated', pose);
  const second = await executor.prepare('alias', { ...pose, x: pose.x + 1 });
  let release;
  let enter;
  const entered = new Promise(resolve => { enter = resolve; });
  state.onModify = async () => {
    enter();
    await new Promise(resolve => { release = resolve; });
    Object.assign(state.component, pose);
    return nativeComponent(state.component);
  };
  const running = executor.apply(confirm(first));
  await entered;
  try {
    await assert.rejects(executor.apply(confirm(second)), /another_edit_in_progress/);
  } finally {
    release();
  }
  assert.equal((await running).status, 'succeeded');
  assert.equal(state.calls.filter(call => call === 'component.modify').length, 1);
});
