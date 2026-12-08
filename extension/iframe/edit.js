import { captureCurrentScope } from './capture.js';
import { canonicalJson, sha256Hex, targetForSnapshot } from './ipc.js';

const MAX_COORDINATE = 1_000_000;
const MAX_LINE_WIDTH = 10_000;
const POINT_TOLERANCE = 1e-5;
const POSE_FIELDS = ['primitiveId', 'x', 'y', 'rotation'];
const LINE_FIELDS = ['net', 'layer', 'startX', 'startY', 'endX', 'endY', 'lineWidth'];

function stateJson(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('native_number_not_finite');
    return canonicalJson(Number.isSafeInteger(value) ? value : String(value));
  }
  if (Array.isArray(value)) return `[${value.map(stateJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${canonicalJson(key)}:${stateJson(value[key])}`).join(',')}}`;
  }
  return canonicalJson(value);
}

function apiValue(object, getter) {
  if (typeof object?.[getter] !== 'function') throw new Error(`api_missing:${getter}`);
  const value = object[getter]();
  if (value === undefined || value === null) throw new Error(`api_value_unknown:${getter}`);
  return value;
}

function assertExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('operation_shape_invalid');
  }
}

function assertFinite(value, name, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`operation_${name}_out_of_range`);
  }
}

function componentState(component) {
  const state = {
    primitiveId: apiValue(component, 'getState_PrimitiveId'),
    designator: apiValue(component, 'getState_Designator'),
    x: apiValue(component, 'getState_X'),
    y: apiValue(component, 'getState_Y'),
    rotation: apiValue(component, 'getState_Rotation'),
    layer: apiValue(component, 'getState_Layer'),
    primitiveLock: apiValue(component, 'getState_PrimitiveLock'),
  };
  for (const field of ['x', 'y']) assertBoundedCoordinate(state[field], `native_${field}`);
  assertFinite(state.rotation, 'native_rotation', -360, 360);
  if (typeof state.primitiveId !== 'string' || typeof state.designator !== 'string' ||
    !Number.isInteger(state.layer) || typeof state.primitiveLock !== 'boolean') throw new Error('component_state_invalid');
  return state;
}

function lineState(line) {
  const state = {
    primitiveId: apiValue(line, 'getState_PrimitiveId'),
    net: apiValue(line, 'getState_Net'),
    layer: apiValue(line, 'getState_Layer'),
    startX: apiValue(line, 'getState_StartX'),
    startY: apiValue(line, 'getState_StartY'),
    endX: apiValue(line, 'getState_EndX'),
    endY: apiValue(line, 'getState_EndY'),
    lineWidth: apiValue(line, 'getState_LineWidth'),
  };
  for (const field of ['startX', 'startY', 'endX', 'endY']) assertBoundedCoordinate(state[field], `native_${field}`);
  assertFinite(state.lineWidth, 'native_line_width', Number.EPSILON, MAX_LINE_WIDTH);
  if (typeof state.primitiveId !== 'string' || !state.primitiveId || typeof state.net !== 'string' ||
    !Number.isInteger(state.layer)) throw new Error('line_state_invalid');
  return state;
}

function assertBoundedCoordinate(value, field) {
  assertFinite(value, field, -MAX_COORDINATE, MAX_COORDINATE);
}

function sameTarget(registration, snapshot, target) {
  const project = snapshot.project.value.uuid;
  const document = snapshot.currentDocument.value.uuid;
  const board = snapshot.board.value;
  return registration.schema_version === 'pcb-agent-native-copy/1' && registration.verified === true &&
    typeof registration.session_id === 'string' && registration.session_id.length > 0 &&
    registration.project_uuid === project && registration.document_uuid === document &&
    board.pcbUuid.status === 'observed' && board.parentProjectUuid.status === 'observed' &&
    board.parentProjectUuid.value === project && snapshot.currentDocument.value.parentProjectUuid === project &&
    registration.pcb_uuid === board.pcbUuid.value && registration.board_identity === board.identity.value &&
    project === target.project.native_id && document === target.documents[0].native_id &&
    document === registration.pcb_uuid;
}

function snapshotComponent(snapshot, primitiveId) {
  const rows = snapshot.details.components.filter(row => row.primitiveId?.value === primitiveId);
  if (rows.length !== 1 || rows[0].primitiveId?.status !== 'observed' ||
    !['x', 'y', 'rotation', 'layer', 'designator'].every(field => rows[0][field]?.status === 'observed')) {
    throw new Error('component_baseline_not_observed');
  }
  return rows[0];
}

function pointInRegion(x, y, region, margin = 0) {
  return x - margin >= region.minX && x + margin <= region.maxX && y - margin >= region.minY && y + margin <= region.maxY;
}

function validateLineConstraints(constraints, target, operation) {
  if (constraints?.status !== 'observed' || constraints.target_sha256 !== target.target_sha256) {
    throw new Error('line_constraints_not_bound_to_current_target');
  }
  const region = constraints.region;
  if (region?.shape !== 'axis_aligned_rectangle') throw new Error('line_region_not_observed');
  for (const field of ['minX', 'minY', 'maxX', 'maxY']) assertBoundedCoordinate(region[field], `region_${field}`);
  if (region.minX >= region.maxX || region.minY >= region.maxY) throw new Error('line_region_invalid');
  assertFinite(constraints.minimum_width, 'minimum_width', Number.EPSILON, MAX_LINE_WIDTH);
  assertFinite(constraints.maximum_width, 'maximum_width', constraints.minimum_width, MAX_LINE_WIDTH);
  if (operation.lineWidth < constraints.minimum_width || operation.lineWidth > constraints.maximum_width) {
    throw new Error('line_width_outside_observed_constraints');
  }
  if (!pointInRegion(operation.startX, operation.startY, region, operation.lineWidth / 2) ||
    !pointInRegion(operation.endX, operation.endY, region, operation.lineWidth / 2)) throw new Error('line_outside_observed_region');
  if (!Array.isArray(constraints.signal_layer_ids) || !constraints.signal_layer_ids.includes(operation.layer)) {
    throw new Error('line_layer_not_in_observed_signal_layers');
  }
  return { region: { ...region }, minimum_width: constraints.minimum_width,
    maximum_width: constraints.maximum_width, signal_layer_ids: [...constraints.signal_layer_ids] };
}

function segmentCoversOperation(segment, operation) {
  if (segment.net !== operation.net || segment.layer !== operation.layer ||
    Math.abs(segment.lineWidth - operation.lineWidth) > POINT_TOLERANCE) return null;
  const dx = operation.endX - operation.startX;
  const dy = operation.endY - operation.startY;
  const lengthSquared = dx * dx + dy * dy;
  const length = Math.sqrt(lengthSquared);
  const points = [[segment.startX, segment.startY], [segment.endX, segment.endY]];
  if (points.some(([x, y]) => Math.abs((x - operation.startX) * dy - (y - operation.startY) * dx) / length > POINT_TOLERANCE)) {
    return null;
  }
  const projections = points.map(([x, y]) => ((x - operation.startX) * dx + (y - operation.startY) * dy) / lengthSquared);
  const start = Math.max(0, Math.min(...projections));
  const end = Math.min(1, Math.max(...projections));
  return end > start ? [start, end] : null;
}

function coveredByLines(lines, operation) {
  const intervals = lines.map(line => segmentCoversOperation(line, operation)).filter(Boolean).sort((a, b) => a[0] - b[0]);
  let coveredUntil = 0;
  const tolerance = POINT_TOLERANCE / Math.hypot(operation.endX - operation.startX, operation.endY - operation.startY);
  for (const [start, end] of intervals) {
    if (start > coveredUntil + tolerance) return false;
    coveredUntil = Math.max(coveredUntil, end);
    if (coveredUntil >= 1 - tolerance) return true;
  }
  return false;
}

function newAttemptId() {
  if (typeof globalThis.crypto?.randomUUID !== 'function') throw new Error('secure_attempt_id_unavailable');
  return globalThis.crypto.randomUUID();
}

const ATTEMPT_JOURNAL_SCHEMA = 'pcb-agent-edit-attempt-journal/1';
const TERMINAL_ATTEMPT_STATUSES = new Set(['succeeded', 'failed', 'outcome_unknown']);
const DEFAULT_ATTEMPT_JOURNAL_KEY = ['pcb-agent', 'native-edit-attempts', '1'].join('/');

function validateAttemptJournal(value) {
  if (value === undefined) return { schema_version: ATTEMPT_JOURNAL_SCHEMA, attempts: [] };
  if (!value || value.schema_version !== ATTEMPT_JOURNAL_SCHEMA || !Array.isArray(value.attempts)) {
    throw new Error('attempt_store_history_invalid');
  }
  const ids = new Set();
  for (const record of value.attempts) {
    if (!record || typeof record.attemptId !== 'string' || !record.attemptId ||
      !/^[0-9a-f]{64}$/.test(record.targetKey) || !/^[0-9a-f]{64}$/.test(record.targetSha256) ||
      !/^[0-9a-f]{64}$/.test(record.baselineSha256) || record.consumed !== true ||
      !['starting', ...TERMINAL_ATTEMPT_STATUSES].includes(record.status) || ids.has(record.attemptId)) {
      throw new Error('attempt_store_history_invalid');
    }
    ids.add(record.attemptId);
  }
  return JSON.parse(JSON.stringify(value));
}

export function createStorageAttemptStore(storage, key = DEFAULT_ATTEMPT_JOURNAL_KEY) {
  if (typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof storage?.setExtensionUserConfig !== 'function') throw new Error('attempt_store_storage_api_unavailable');
  let queue = Promise.resolve();
  const serialize = action => {
    const next = queue.then(action, action);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };
  const read = async () => validateAttemptJournal(await storage.getExtensionUserConfig(key));
  const write = async journal => {
    if (await storage.setExtensionUserConfig(key, journal) !== true) throw new Error('attempt_store_write_failed');
    if (stateJson(await read()) !== stateJson(journal)) throw new Error('attempt_store_readback_failed');
  };
  return {
    load: () => serialize(async () => (await read()).attempts),
    reserve: record => serialize(async () => {
      const journal = await read();
      if (journal.attempts.some(item => item.attemptId === record.attemptId)) throw new Error('attempt_id_already_persisted');
      if (journal.attempts.some(item => item.targetKey === record.targetKey &&
        ['starting', 'outcome_unknown'].includes(item.status))) throw new Error('attempt_target_locked');
      const next = { ...journal, attempts: [...journal.attempts, { ...record, status: 'starting', consumed: true }] };
      await write(next);
    }),
    finish: (attemptId, status) => serialize(async () => {
      if (!TERMINAL_ATTEMPT_STATUSES.has(status)) throw new Error('attempt_status_invalid');
      const journal = await read();
      const index = journal.attempts.findIndex(item => item.attemptId === attemptId);
      if (index < 0 || (journal.attempts[index].status !== 'starting' && status !== 'outcome_unknown')) {
        throw new Error('attempt_not_reserved');
      }
      const attempts = journal.attempts.map((item, itemIndex) => itemIndex === index ? { ...item, status } : item);
      await write({ ...journal, attempts });
    }),
  };
}

/**
 * registeredTargets maps targetId to a trusted, verified pcb-agent-native-copy/1
 * registration plus document_uuid, pcb_uuid, board_identity and component_region.
 * prepare(targetId, { type: 'component.pose', primitiveId, x, y, rotation }) or
 * prepare(targetId, { type: 'copper.line.create', net, layer, startX, startY, endX, endY, lineWidth }).
 * apply({ targetId, attemptId, confirmed: true, confirmationSha256 }) consumes it once.
 * attemptStore is the trusted host's durable journal; a missing store disables
 * edits. Storage persistence and iframe bridging still require client testing.
 */
export class NativeEditExecutor {
  constructor({ api, capture = () => captureCurrentScope(api), registeredTargets,
    captureLineConstraints, createAttemptId = newAttemptId, attemptStore }) {
    if (typeof attemptStore?.load !== 'function' || typeof attemptStore?.reserve !== 'function' ||
      typeof attemptStore?.finish !== 'function') throw new Error('durable_attempt_store_required');
    this.api = api;
    this.capture = capture;
    this.registeredTargets = registeredTargets;
    this.captureLineConstraints = captureLineConstraints;
    this.createAttemptId = createAttemptId;
    this.attemptStore = attemptStore;
    this.attempts = new Map();
    this.targetLocks = new Set();
    this.attemptsLoaded = false;
    this.attemptsLoading = null;
  }

  async loadAttemptHistory() {
    if (this.attemptsLoaded) return;
    if (!this.attemptsLoading) {
      this.attemptsLoading = (async () => {
        const records = await this.attemptStore.load();
        if (!Array.isArray(records)) throw new Error('attempt_store_history_invalid');
        const ids = new Set();
        for (const record of records) {
          const journal = validateAttemptJournal({ schema_version: ATTEMPT_JOURNAL_SCHEMA, attempts: [record] });
          const saved = journal.attempts[0];
          if (ids.has(saved.attemptId)) throw new Error('attempt_store_history_invalid');
          ids.add(saved.attemptId);
          // A verified terminal status can survive a previous run's failed storage readback; its attempt stays consumed.
          this.attempts.set(saved.attemptId, { attemptId: saved.attemptId, targetKey: saved.targetKey,
            status: saved.status === 'starting' ? 'outcome_unknown' : saved.status, persisted: true });
        }
        this.attemptsLoaded = true;
      })().catch(error => {
        this.attemptsLoading = null;
        throw error;
      });
    }
    await this.attemptsLoading;
  }

  getRegistration(targetId) {
    const registration = this.registeredTargets instanceof Map
      ? this.registeredTargets.get(targetId) : this.registeredTargets?.[targetId];
    if (!registration) throw new Error('registered_copy_required');
    return registration;
  }

  async readTarget(targetId) {
    const registration = this.getRegistration(targetId);
    const snapshot = await this.capture();
    const target = await targetForSnapshot(snapshot);
    if (snapshot.currentDocument.value.documentType !== 3 || !sameTarget(registration, snapshot, target)) {
      throw new Error('target_changed_or_not_registered');
    }
    return { registration, snapshot, target };
  }

  requireTargetAvailable(targetKey) {
    if ([...this.attempts.values()].some(attempt => attempt.targetKey === targetKey && attempt.status === 'outcome_unknown')) {
      throw new Error('outcome_unknown_no_replay');
    }
    if (this.targetLocks.has(targetKey) || [...this.attempts.values()].some(attempt =>
      attempt.targetKey === targetKey && ['preflight', 'starting', 'dispatching'].includes(attempt.status))) {
      throw new Error('another_edit_in_progress');
    }
  }

  async requireNativeTarget(registration) {
    const project = await this.api.dmt_Project.getCurrentProjectInfo();
    const document = await this.api.dmt_SelectControl.getCurrentDocumentInfo();
    const boards = await this.api.dmt_Board.getAllBoardsInfo();
    if (project?.uuid !== registration.project_uuid || document?.uuid !== registration.document_uuid ||
      document?.documentType !== 3 || document?.parentProjectUuid !== registration.project_uuid ||
      !Array.isArray(boards) || boards.filter(board => board?.parentProjectUuid === registration.project_uuid &&
        board.pcb?.uuid === registration.pcb_uuid &&
        `${board.parentProjectUuid}/${board.schematic?.uuid}/${board.pcb.uuid}` === registration.board_identity).length !== 1) {
      throw new Error('target_changed');
    }
    const projectAfter = await this.api.dmt_Project.getCurrentProjectInfo();
    const documentAfter = await this.api.dmt_SelectControl.getCurrentDocumentInfo();
    if (projectAfter?.uuid !== project.uuid || documentAfter?.uuid !== document.uuid ||
      documentAfter?.documentType !== 3 || documentAfter?.parentProjectUuid !== registration.project_uuid) throw new Error('target_changed');
  }

  async requireSignalLayer(layerId) {
    const layers = await this.api.pcb_Layer.getAllLayers();
    if (!Array.isArray(layers) || layers.filter(layer => layer?.id === layerId && layer.type === 'SIGNAL' &&
      layer.locked === false && (layer.layerStatus === 1 || layer.layerStatus === 2)).length !== 1) {
      throw new Error('line_layer_not_observed_unlocked_signal_layer');
    }
  }

  async readComponent(id, expected) {
    const current = await this.api.pcb_PrimitiveComponent.get(id);
    const state = componentState(current);
    const all = await this.api.pcb_PrimitiveComponent.getAll();
    if (!Array.isArray(all)) throw new Error('component_get_all_invalid');
    const matches = all.filter(component => apiValue(component, 'getState_PrimitiveId') === id);
    if (matches.length !== 1) throw new Error('component_get_all_identity_mismatch');
    const listed = componentState(matches[0]);
    if (state.primitiveId !== id || stateJson(state) !== stateJson(listed)) throw new Error('component_get_get_all_mismatch');
    if (expected && (state.x !== expected.x || state.y !== expected.y || state.rotation !== expected.rotation ||
      state.layer !== expected.layer || state.designator !== expected.designator || state.primitiveLock !== expected.primitiveLock)) {
      throw new Error('component_native_baseline_mismatch');
    }
    return state;
  }

  async readLines() {
    const objects = await this.api.pcb_PrimitiveLine.getAll();
    if (!Array.isArray(objects)) throw new Error('line_get_all_invalid');
    const lines = objects.map(lineState);
    if (new Set(lines.map(line => line.primitiveId)).size !== lines.length) throw new Error('line_ids_not_unique');
    return lines.sort((left, right) => left.primitiveId.localeCompare(right.primitiveId));
  }

  validateOperation(operation, snapshot, registration) {
    if (operation?.type === 'component.pose') {
      assertExactKeys(operation, ['type', ...POSE_FIELDS]);
      if (typeof operation.primitiveId !== 'string' || !operation.primitiveId) throw new Error('component_id_invalid');
      assertBoundedCoordinate(operation.x, 'x');
      assertBoundedCoordinate(operation.y, 'y');
      assertFinite(operation.rotation, 'rotation', 0, 360);
      if (operation.rotation === 360) throw new Error('operation_rotation_out_of_range');
      const region = registration.component_region;
      if (region?.shape !== 'axis_aligned_rectangle') throw new Error('component_region_required');
      for (const field of ['minX', 'minY', 'maxX', 'maxY']) assertBoundedCoordinate(region[field], `region_${field}`);
      if (region.minX >= region.maxX || region.minY >= region.maxY ||
        !pointInRegion(operation.x, operation.y, region)) throw new Error('component_outside_registered_region');
      const baseline = snapshotComponent(snapshot, operation.primitiveId);
      return { operation: { ...operation }, baseline };
    }
    if (operation?.type === 'copper.line.create') {
      assertExactKeys(operation, ['type', ...LINE_FIELDS]);
      if (typeof operation.net !== 'string' || !operation.net ||
        snapshot.details.nets.filter(net => net.name?.status === 'observed' && net.name.value === operation.net).length !== 1) {
        throw new Error('line_net_not_unique_existing_net');
      }
      assertFinite(operation.layer, 'layer', 0, 100);
      if (!(operation.layer === 1 || operation.layer === 2 || (Number.isInteger(operation.layer) && operation.layer >= 15 && operation.layer <= 44))) {
        throw new Error('line_layer_not_copper');
      }
      for (const field of ['startX', 'startY', 'endX', 'endY']) assertBoundedCoordinate(operation[field], field);
      assertFinite(operation.lineWidth, 'line_width', Number.EPSILON, MAX_LINE_WIDTH);
      if (Math.hypot(operation.endX - operation.startX, operation.endY - operation.startY) <= POINT_TOLERANCE) {
        throw new Error('line_zero_or_unresolved_length');
      }
      return { operation: { ...operation } };
    }
    throw new Error('operation_not_allowed');
  }

  async prepare(targetId, operation) {
    await this.loadAttemptHistory();
    const { registration, snapshot, target } = await this.readTarget(targetId);
    const targetKey = await sha256Hex(stateJson({ project_uuid: registration.project_uuid,
      pcb_uuid: registration.pcb_uuid }));
    this.requireTargetAvailable(targetKey);
    const validated = this.validateOperation(operation, snapshot, registration);
    operation = validated.operation;
    let constraints = null;
    let baseline;
    if (operation.type === 'component.pose') {
      baseline = await this.readComponent(operation.primitiveId);
      if (baseline.primitiveLock !== false || baseline.x !== validated.baseline.x.value ||
        baseline.y !== validated.baseline.y.value || baseline.rotation !== validated.baseline.rotation.value ||
        baseline.layer !== validated.baseline.layer.value || baseline.designator !== validated.baseline.designator.value) {
        throw new Error('component_native_baseline_mismatch');
      }
    } else {
      if (typeof this.captureLineConstraints !== 'function') throw new Error('line_constraints_unavailable');
      constraints = validateLineConstraints(await this.captureLineConstraints({ targetId, registration, snapshot, target, operation }), target, operation);
      await this.requireSignalLayer(operation.layer);
      if (!constraints.signal_layer_ids.includes(operation.layer)) throw new Error('line_layer_not_allowed_by_constraints');
      baseline = await this.readLines();
      if (coveredByLines(baseline, operation)) throw new Error('line_geometry_already_present');
    }
    await this.requireNativeTarget(registration);
    const baselineSha256 = await sha256Hex(stateJson(baseline));
    const attemptId = this.createAttemptId();
    if (typeof attemptId !== 'string' || !attemptId || this.attempts.has(attemptId)) throw new Error('attempt_id_not_unique');
    const confirmationSha256 = await sha256Hex(stateJson({
      targetId, targetSha256: target.target_sha256, baselineSha256, operation: validated.operation, constraints,
    }));
    const attempt = { status: 'prepared', targetId, targetKey,
      registration: JSON.parse(JSON.stringify(registration)), target,
      snapshotSha256: target.target_sha256, operation: validated.operation, baseline,
      baselineSha256, constraints, attemptId, confirmationSha256 };
    this.attempts.set(attemptId, attempt);
    return { status: attempt.status, targetId, attemptId, operation: { ...attempt.operation },
      baselineSha256, confirmationSha256, persistence: { save: 'not_requested', independentReopen: 'not_verified' } };
  }

  async apply({ targetId, attemptId, confirmed, confirmationSha256 }) {
    await this.loadAttemptHistory();
    const attempt = this.attempts.get(attemptId);
    if (attempt?.persisted) throw new Error(attempt.status === 'outcome_unknown' ? 'outcome_unknown_no_replay' : 'attempt_already_consumed');
    if (!attempt || attempt.targetId !== targetId) throw new Error('attempt_not_found_for_target');
    if (attempt.status !== 'prepared') throw new Error(attempt.status === 'outcome_unknown' ? 'outcome_unknown_no_replay' : 'attempt_already_consumed');
    if (confirmed !== true || confirmationSha256 !== attempt.confirmationSha256) throw new Error('authorization_required');
    this.requireTargetAvailable(attempt.targetKey);
    this.targetLocks.add(attempt.targetKey);
    attempt.status = 'preflight';
    attempt.reservationAttempted = false;
    attempt.reservationConfirmed = false;
    let dispatched = false;
    try {
      attempt.reservationAttempted = true;
      await this.attemptStore.reserve({ attemptId, targetKey: attempt.targetKey,
        targetSha256: attempt.snapshotSha256, baselineSha256: attempt.baselineSha256 });
      attempt.reservationConfirmed = true;
      attempt.status = 'starting';
      const { snapshot, target } = await this.readTarget(targetId);
      if (target.target_sha256 !== attempt.snapshotSha256 || stateJson(this.getRegistration(targetId)) !== stateJson(attempt.registration)) {
        throw new Error('target_or_registration_changed');
      }
      if (attempt.operation.type === 'component.pose') {
        const row = snapshotComponent(snapshot, attempt.operation.primitiveId);
        const current = await this.readComponent(attempt.operation.primitiveId, {
          x: row.x.value, y: row.y.value, rotation: row.rotation.value,
          layer: row.layer.value, designator: row.designator.value, primitiveLock: false,
        });
        if (stateJson(current) !== stateJson(attempt.baseline)) throw new Error('component_baseline_changed');
        await this.requireNativeTarget(attempt.registration);
        attempt.status = 'dispatching';
        dispatched = true;
        const result = await this.api.pcb_PrimitiveComponent.modify(attempt.operation.primitiveId, {
          x: attempt.operation.x, y: attempt.operation.y, rotation: attempt.operation.rotation,
        });
        await this.requireNativeTarget(attempt.registration);
        const readback = await this.readComponent(attempt.operation.primitiveId);
        await this.requireNativeTarget(attempt.registration);
        if (!result || typeof result.getState_PrimitiveId !== 'function' || result.getState_PrimitiveId() !== attempt.operation.primitiveId) {
          return await this.finish(attempt, 'failed', 'native_business_result_failed', { before: attempt.baseline, after: readback });
        }
        const operation = attempt.operation;
        const before = attempt.baseline;
        if (readback.x !== operation.x || readback.y !== operation.y || readback.rotation !== operation.rotation ||
          readback.layer !== before.layer || readback.designator !== before.designator || readback.primitiveLock !== false) {
          return await this.finish(attempt, 'failed', 'postcondition_failed');
        }
        return await this.finish(attempt, 'succeeded', null, { before, after: readback });
      }

      const constraints = validateLineConstraints(
        await this.captureLineConstraints({ targetId, registration: attempt.registration, snapshot, target, operation: attempt.operation }),
        target, attempt.operation,
      );
      if (stateJson(constraints) !== stateJson(attempt.constraints)) throw new Error('line_constraints_changed');
      await this.requireSignalLayer(attempt.operation.layer);
      const lines = await this.readLines();
      if (stateJson(lines) !== stateJson(attempt.baseline)) throw new Error('line_baseline_changed');
      await this.requireNativeTarget(attempt.registration);
      attempt.status = 'dispatching';
      dispatched = true;
      const operation = attempt.operation;
      const created = await this.api.pcb_PrimitiveLine.create(operation.net, operation.layer,
        operation.startX, operation.startY, operation.endX, operation.endY, operation.lineWidth, false);
      await this.requireNativeTarget(attempt.registration);
      if (!created || typeof created.getState_PrimitiveId !== 'function') {
        const afterLines = await this.readLines();
        await this.requireNativeTarget(attempt.registration);
        return await this.finish(attempt, 'failed', 'native_business_result_failed', { afterLines });
      }
      const createdId = apiValue(created, 'getState_PrimitiveId');
      const getResult = await this.api.pcb_PrimitiveLine.get(createdId);
      if (!getResult) return await this.finish(attempt, 'failed', 'postcondition_failed');
      const readback = lineState(getResult);
      const afterLines = await this.readLines();
      await this.requireNativeTarget(attempt.registration);
      const listed = afterLines.find(line => line.primitiveId === createdId);
      if (lines.some(line => line.primitiveId === createdId) || readback.primitiveId !== createdId || !listed ||
        stateJson(readback) !== stateJson(listed) || !segmentCoversOperation(readback, operation) ||
        !coveredByLines(afterLines, operation)) {
        return await this.finish(attempt, 'failed', 'postcondition_failed', { lineId: createdId, readback });
      }
      return await this.finish(attempt, 'succeeded', null, { lineId: createdId, readback, baselineLineCount: lines.length,
        readbackLineCount: afterLines.length, coverageVerified: true });
    } catch (error) {
      return await this.finish(attempt, dispatched || !attempt.reservationConfirmed ? 'outcome_unknown' : 'failed',
        dispatched || !attempt.reservationConfirmed ? 'outcome_unknown' : error.message || 'preflight_failed');
    } finally {
      this.targetLocks.delete(attempt.targetKey);
    }
  }

  async finish(attempt, status, error, postcondition = null) {
    let finalStatus = status;
    let finalError = error;
    if (attempt.reservationAttempted) {
      try {
        await this.attemptStore.finish(attempt.attemptId, status);
      } catch {
        finalStatus = 'outcome_unknown';
        finalError = 'attempt_store_finish_failed';
        if (status !== 'outcome_unknown') {
          try { await this.attemptStore.finish(attempt.attemptId, 'outcome_unknown'); } catch { /* remain locked in memory */ }
        }
      }
    }
    attempt.status = finalStatus;
    attempt.receipt = { status: finalStatus, attemptId: attempt.attemptId, targetId: attempt.targetId,
      targetSha256: attempt.snapshotSha256, baselineSha256: attempt.baselineSha256, error, postcondition,
      persistence: { save: 'not_requested', independentReopen: 'not_verified' } };
    attempt.receipt.error = finalError;
    return { ...attempt.receipt };
  }
}
